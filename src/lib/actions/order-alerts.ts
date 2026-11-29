import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { normalizeNgMobile } from "@/lib/phone";
import { requireAdmin } from "./auth";
import { notificationCapabilities, whatsappAvailable } from "./notify-server";
import { sendTestAdminAlert } from "./order-alerts-server";

// Same documented types.ts gap as notify-server.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (table: string) => any };

export type OrderAlertPrefs = {
  /** The address alerts are sent to: the one this admin signs in with. */
  loginEmail: string | null;
  emailEnabled: boolean;
  smsEnabled: boolean;
  whatsappEnabled: boolean;
  /** Saved in international form (+234...), or null. */
  phone: string | null;
  /** What this deployment can actually send, so the screen can say so honestly. */
  canEmail: boolean;
  canSms: boolean;
  canWhatsapp: boolean;
};

export type OrderAlertResult<T extends object = object> =
  ({ ok: true } & T) | { ok: false; error: string };

const fail = (e: unknown): { ok: false; error: string } => ({
  ok: false,
  error: e instanceof Error ? e.message : "Something went wrong.",
});

/** One test message per admin per minute: SMS costs money and email gets flagged as spam. */
const TEST_COOLDOWN_MS = 60_000;

/** This admin's own alert settings (never anyone else's). */
export const getOrderAlertPrefs = createServerFn({ method: "POST" }).handler(
  async (): Promise<OrderAlertResult<{ prefs: OrderAlertPrefs }>> => {
    let adminId: string;
    try {
      adminId = await requireAdmin();
    } catch (e) {
      return fail(e);
    }

    const [{ data: prefs }, { data: userRes }] = await Promise.all([
      db
        .from("admin_alert_prefs")
        .select("email_enabled, sms_enabled, whatsapp_enabled, phone")
        .eq("user_id", adminId)
        .maybeSingle(),
      supabaseAdmin.auth.admin.getUserById(adminId),
    ]);
    const cap = notificationCapabilities();
    return {
      ok: true,
      prefs: {
        loginEmail: userRes?.user?.email ?? null,
        emailEnabled: (prefs?.email_enabled as boolean | undefined) ?? true,
        smsEnabled: (prefs?.sms_enabled as boolean | undefined) ?? false,
        whatsappEnabled: (prefs?.whatsapp_enabled as boolean | undefined) ?? false,
        phone: (prefs?.phone as string | null | undefined) ?? null,
        canEmail: cap.email,
        canSms: cap.sms,
        canWhatsapp: whatsappAvailable(),
      },
    };
  },
);

const prefsSchema = z.object({
  emailEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  whatsappEnabled: z.boolean(),
  phone: z.string().trim().max(30).nullish(),
});

export const saveOrderAlertPrefs = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => prefsSchema.parse(data))
  .handler(async ({ data }): Promise<OrderAlertResult<{ phone: string | null }>> => {
    let adminId: string;
    try {
      adminId = await requireAdmin();
    } catch (e) {
      return fail(e);
    }

    const typed = (data.phone ?? "").trim();
    const phone = typed ? normalizeNgMobile(typed) : null;
    if (typed && !phone) {
      return { ok: false, error: "Enter a Nigerian mobile number, for example 0803 123 4567." };
    }
    if ((data.smsEnabled || data.whatsappEnabled) && !phone) {
      return { ok: false, error: "Add your mobile number to get text or WhatsApp alerts." };
    }

    const { error } = await db.from("admin_alert_prefs").upsert(
      {
        user_id: adminId,
        email_enabled: data.emailEnabled,
        sms_enabled: data.smsEnabled,
        whatsapp_enabled: data.whatsappEnabled,
        phone,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );
    if (error) {
      console.error("saveOrderAlertPrefs failed", error.message);
      return { ok: false, error: "Could not save your alert settings." };
    }
    return { ok: true, phone };
  });

const testSchema = z.object({ channel: z.enum(["email", "sms", "whatsapp"]) });

/** Sends a sample alert to THIS admin only (their sign-in email, or their saved number). */
export const sendTestOrderAlert = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => testSchema.parse(data))
  .handler(async ({ data }): Promise<OrderAlertResult> => {
    let adminId: string;
    try {
      adminId = await requireAdmin();
    } catch (e) {
      return fail(e);
    }

    let to: string | null;
    if (data.channel === "email") {
      const { data: userRes } = await supabaseAdmin.auth.admin.getUserById(adminId);
      to = userRes?.user?.email ?? null;
      if (!to) return { ok: false, error: "Your account has no email address." };
    } else {
      const { data: prefs } = await db
        .from("admin_alert_prefs")
        .select("phone")
        .eq("user_id", adminId)
        .maybeSingle();
      to = (prefs?.phone as string | null | undefined) ?? null;
      if (!to) return { ok: false, error: "Save your mobile number first." };
    }

    // Take the cooldown slot atomically: the row exists, and only one request can move
    // last_test_at forward within the window.
    await db
      .from("admin_alert_prefs")
      .upsert({ user_id: adminId }, { onConflict: "user_id", ignoreDuplicates: true });
    const cutoff = new Date(Date.now() - TEST_COOLDOWN_MS).toISOString();
    const { data: slot } = await db
      .from("admin_alert_prefs")
      .update({ last_test_at: new Date().toISOString() })
      .eq("user_id", adminId)
      .or(`last_test_at.is.null,last_test_at.lt.${cutoff}`)
      .select("user_id");
    if (!slot || slot.length === 0) {
      return { ok: false, error: "A test was just sent. Wait a minute before sending another." };
    }

    return sendTestAdminAlert(data.channel, to);
  });
