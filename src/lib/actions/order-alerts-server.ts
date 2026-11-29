import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  renderAdminOrderEmail,
  renderAdminOrderSms,
  renderAdminOrderWhatsApp,
  type AdminAlertContext,
  type NotifyBrand,
  type NotifyEvent,
  type NotifyOrder,
} from "@/lib/notify-templates";
import {
  loadBrand,
  loadNotifyContext,
  notificationCapabilities,
  notifyOrder,
  sendEmail,
  sendSms,
  sendWhatsApp,
  whatsappAvailable,
  type NotifyChannel,
} from "./notify-server";

/**
 * Admin order alerts (server-only, never import this from a route or component).
 *
 * An alert goes out when an order needs attention: a pay-on-delivery order the moment it is
 * placed, an online order the moment its payment is confirmed. Every active admin gets one by
 * email (unless they turned it off) and by SMS (if they turned it on and gave a number).
 *
 * Like the customer messages, nothing here ever throws, and each (order, channel, person) is
 * sent at most once, however many times the payment webhook and the verify page both fire.
 */

// Same documented types.ts gap as notify-server.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (table: string) => any; rpc: (fn: string) => any };

export type AlertEvent = Extract<NotifyEvent, "order_placed" | "payment_received">;

/** Alerts can also go out on WhatsApp, which customer messages do not use. */
export type AlertChannel = NotifyChannel | "whatsapp";

type Recipient = {
  user_id: string;
  email: string;
  phone: string | null;
  email_enabled: boolean;
  sms_enabled: boolean;
  /** Absent until the WhatsApp migration has run, which counts as off. */
  whatsapp_enabled?: boolean;
};

async function loadRecipients(): Promise<Recipient[]> {
  const { data, error } = await db.rpc("admin_alert_recipients");
  if (error) {
    console.error("admin_alert_recipients failed", error.message);
    return [];
  }
  return (data ?? []) as Recipient[];
}

/** Reserve the right to send. Null means someone already has, or it was already sent. */
async function claim(
  orderId: string,
  userId: string,
  channel: AlertChannel,
  recipient: string,
  provider: string,
): Promise<string | null> {
  const { data, error } = await db
    .from("admin_alert_log")
    .insert({ order_id: orderId, user_id: userId, channel, recipient, provider, status: "pending" })
    .select("id")
    .maybeSingle();
  if (!error && data) return data.id as string;
  if (error && error.code !== "23505") {
    console.error("admin_alert_log insert failed", orderId, channel, error.message);
    return null;
  }
  // Unique violation: only a previously FAILED send may be retried.
  const { data: claimed } = await db
    .from("admin_alert_log")
    .update({ status: "pending", error: null, provider })
    .eq("order_id", orderId)
    .eq("channel", channel)
    .eq("recipient", recipient)
    .eq("status", "failed")
    .select("id")
    .maybeSingle();
  return (claimed?.id as string | undefined) ?? null;
}

async function finish(
  id: string,
  result:
    { status: "sent"; messageId: string | null } | { status: "failed" | "skipped"; error: string },
) {
  const patch =
    result.status === "sent"
      ? { status: "sent", provider_message_id: result.messageId, sent_at: new Date().toISOString() }
      : { status: result.status, error: result.error.slice(0, 500) };
  const { error } = await db.from("admin_alert_log").update(patch).eq("id", id);
  if (error) console.error("admin_alert_log update failed", id, error.message);
}

/** One message to one person on one channel: claim it, send it, record what happened. */
async function deliver(args: {
  orderId: string;
  userId: string;
  channel: AlertChannel;
  to: string;
  available: boolean;
  unavailableReason: string;
  send: () => Promise<{ id: string | null }>;
}): Promise<void> {
  const provider = args.channel === "email" ? "sendgrid" : "twilio";
  const logId = await claim(args.orderId, args.userId, args.channel, args.to, provider);
  if (!logId) return;
  if (!args.available) {
    await finish(logId, { status: "skipped", error: args.unavailableReason });
    return;
  }
  try {
    const { id } = await args.send();
    await finish(logId, { status: "sent", messageId: id });
  } catch (err) {
    await finish(logId, {
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function notifyAdminsOfOrder(orderId: string, event: AlertEvent): Promise<void> {
  try {
    const [ctx, recipients] = await Promise.all([loadNotifyContext(orderId), loadRecipients()]);
    if (!ctx || recipients.length === 0) return;

    const { row, order, brand } = ctx;
    const cap = notificationCapabilities();
    const alert: AdminAlertContext = {
      payOnDelivery: row.payment_method === "delivery",
      customerPhone: row.customer_phone,
      customerEmail: row.customer_email,
      city: row.shipping_city,
    };
    const email = renderAdminOrderEmail(order, brand, alert);
    const sms = renderAdminOrderSms(order, brand, alert);
    const whatsapp = renderAdminOrderWhatsApp(order, brand, alert);

    const jobs: Promise<void>[] = [];
    for (const r of recipients) {
      if (r.email_enabled && r.email) {
        jobs.push(
          deliver({
            orderId,
            userId: r.user_id,
            channel: "email",
            to: r.email,
            available: cap.email,
            unavailableReason: "Email isn't configured (SENDGRID_API_KEY / NOTIFY_FROM_EMAIL)",
            send: () => sendEmail(r.email, email, brand.name),
          }),
        );
      }
      if (r.sms_enabled && r.phone) {
        const phone = r.phone;
        jobs.push(
          deliver({
            orderId,
            userId: r.user_id,
            channel: "sms",
            to: phone,
            available: cap.sms,
            unavailableReason: "SMS isn't enabled on this deployment",
            send: () => sendSms(phone, sms),
          }),
        );
      }
      if (r.whatsapp_enabled && r.phone) {
        const phone = r.phone;
        jobs.push(
          deliver({
            orderId,
            userId: r.user_id,
            channel: "whatsapp",
            to: phone,
            available: whatsappAvailable(),
            unavailableReason: "WhatsApp isn't enabled on this deployment",
            send: () => sendWhatsApp(phone, whatsapp),
          }),
        );
      }
    }
    // Everyone at once: a slow provider call must not hold up the rest, or the checkout.
    await Promise.allSettled(jobs);
  } catch (err) {
    // Never let an alert problem escape into checkout / payment flows.
    console.error(
      "notifyAdminsOfOrder failed",
      orderId,
      event,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Tell the customer (as before) AND the admins that an order is placed or paid. The two are
 * independent and run in parallel, and each catches its own errors.
 */
export async function announceOrder(orderId: string, event: AlertEvent): Promise<void> {
  await Promise.allSettled([notifyOrder(orderId, event), notifyAdminsOfOrder(orderId, event)]);
}

/** A made-up order, so a test alert looks exactly like a real one. */
function sampleOrder(): NotifyOrder {
  return {
    id: "7e57e57e-0000-4000-8000-000000000000",
    customerName: "Sample Customer",
    total: 36500,
    subtotal: 34000,
    shipping: 2500,
    discount: 0,
    address: "12 Sample Street, Ikeja, Lagos",
    items: [
      {
        name: "Sample Red Wine",
        size: "750ml",
        qty: 2,
        price: 12000,
        unit: "bottle",
        bottlesPerUnit: 1,
      },
      {
        name: "Sample Whiskey",
        size: "700ml",
        qty: 1,
        price: 10000,
        unit: "bottle",
        bottlesPerUnit: 1,
      },
    ],
    courier: { provider: null, trackingUrl: null, riderName: null, riderPhone: null },
  };
}

/** Sends one sample alert to one address or number. Used by the "send me a test" buttons. */
export async function sendTestAdminAlert(
  channel: AlertChannel,
  to: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const cap = notificationCapabilities();
    const brand: NotifyBrand = await loadBrand();
    const order = sampleOrder();
    const alert: AdminAlertContext = {
      payOnDelivery: true,
      customerPhone: "08031234567",
      customerEmail: "customer@example.com",
      city: "Lagos",
      test: true,
    };
    if (channel === "email") {
      if (!cap.email) return { ok: false, error: "Email isn't set up on this deployment yet." };
      await sendEmail(to, renderAdminOrderEmail(order, brand, alert), brand.name);
    } else if (channel === "sms") {
      if (!cap.sms) return { ok: false, error: "SMS is switched off on this deployment." };
      await sendSms(to, renderAdminOrderSms(order, brand, alert));
    } else {
      if (!whatsappAvailable()) {
        return { ok: false, error: "WhatsApp is switched off on this deployment." };
      }
      await sendWhatsApp(to, renderAdminOrderWhatsApp(order, brand, alert));
    }
    return { ok: true };
  } catch (err) {
    console.error("sendTestAdminAlert failed", channel, err instanceof Error ? err.message : err);
    return { ok: false, error: err instanceof Error ? err.message : "The test could not be sent." };
  }
}
