import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import {
  useOrderAlertPrefs,
  useSaveOrderAlertPrefs,
  useSendTestOrderAlert,
} from "@/lib/queries/order-alerts";

// Each admin's own order alert settings. They save separately from the store settings above:
// they belong to the person, not to the store.
export function OrderAlertsCard() {
  const prefs = useOrderAlertPrefs();
  const save = useSaveOrderAlertPrefs();
  const test = useSendTestOrderAlert();

  const [emailOn, setEmailOn] = useState(true);
  const [smsOn, setSmsOn] = useState(false);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Fill the form from what is saved (and again after a save, which normalises the number).
  useEffect(() => {
    if (!prefs.data) return;
    setEmailOn(prefs.data.emailEnabled);
    setSmsOn(prefs.data.smsEnabled);
    setPhone(prefs.data.phone ?? "");
  }, [prefs.data]);

  const saved = prefs.data;
  const dirty =
    !!saved &&
    (emailOn !== saved.emailEnabled ||
      smsOn !== saved.smsEnabled ||
      phone.trim() !== (saved.phone ?? ""));

  function handleSave() {
    setError(null);
    save.mutate(
      { emailEnabled: emailOn, smsEnabled: smsOn, phone },
      {
        onSuccess: () => toast.success("Alert settings saved."),
        onError: (e) => setError(e instanceof Error ? e.message : "Could not save."),
      },
    );
  }

  function handleTest(channel: "email" | "sms") {
    test.mutate(channel, {
      onSuccess: () =>
        toast.success(
          channel === "email" ? "Test email sent. Check your inbox." : "Test text sent.",
        ),
      onError: (e) => toast.error(e instanceof Error ? e.message : "The test could not be sent."),
    });
  }

  return (
    <section className="glass rounded-2xl p-5 sm:p-6">
      <div className="flex items-start gap-3 mb-5">
        <div className="h-9 w-9 rounded-lg bg-primary/10 grid place-items-center shrink-0">
          <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
        </div>
        <div>
          <h2 className="font-display font-bold">Order alerts</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Get a message when an order needs attention: a pay-on-delivery order when it is placed,
            an online order once it is paid. These are your own settings and they save separately
            from the ones above.
          </p>
        </div>
      </div>

      {prefs.isLoading ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Loading your alerts…</p>
      ) : prefs.isError ? (
        <div role="alert" className="py-6 text-center">
          <p className="text-sm text-destructive">
            {prefs.error instanceof Error ? prefs.error.message : "Could not load your alerts."}
          </p>
          <button
            type="button"
            onClick={() => prefs.refetch()}
            className="mt-3 rounded-full bg-surface-2 px-5 py-2 text-sm font-bold"
          >
            Try again
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <label htmlFor="alert-email" className="text-sm font-semibold">
                Email me
              </label>
              <p className="text-xs text-muted-foreground break-all">
                {saved?.loginEmail ? `Sent to ${saved.loginEmail}` : "Sent to your sign-in email"}
              </p>
              {saved && !saved.canEmail && (
                <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                  Email isn't set up on this deployment yet, so nothing will send.
                </p>
              )}
            </div>
            <Switch id="alert-email" checked={emailOn} onCheckedChange={setEmailOn} />
          </div>

          <div className="space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <label htmlFor="alert-sms" className="text-sm font-semibold">
                  Text me
                </label>
                <p className="text-xs text-muted-foreground">
                  A short SMS with the order number, the amount and the city.
                </p>
                {saved && !saved.canSms && (
                  <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                    Text messages are switched off on this deployment. See the deployment guide to
                    turn them on.
                  </p>
                )}
              </div>
              <Switch id="alert-sms" checked={smsOn} onCheckedChange={setSmsOn} />
            </div>
            <div>
              <label htmlFor="alert-phone" className="text-xs font-semibold text-muted-foreground">
                Your mobile number
              </label>
              <input
                id="alert-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0803 123 4567"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "alert-error" : undefined}
                className="mt-1 w-full bg-input rounded-lg px-4 py-2.5 text-sm outline-none focus:ring-2 ring-primary"
              />
              {error && (
                <p id="alert-error" role="alert" className="mt-1 text-xs text-destructive">
                  {error}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSave}
              disabled={!dirty || save.isPending}
              className="rounded-full bg-primary text-primary-foreground px-5 py-2.5 text-sm font-bold disabled:opacity-60"
            >
              {save.isPending ? "Saving…" : "Save alerts"}
            </button>
            <button
              type="button"
              onClick={() => handleTest("email")}
              disabled={dirty || test.isPending || !saved?.canEmail}
              className="rounded-full bg-surface-2 px-5 py-2.5 text-sm font-bold disabled:opacity-60"
            >
              Send test email
            </button>
            <button
              type="button"
              onClick={() => handleTest("sms")}
              disabled={dirty || test.isPending || !saved?.canSms || !saved?.phone}
              className="rounded-full bg-surface-2 px-5 py-2.5 text-sm font-bold disabled:opacity-60"
            >
              Send test text
            </button>
          </div>
          {dirty && (
            <p className="text-xs text-muted-foreground">Save your changes, then send a test.</p>
          )}
        </div>
      )}
    </section>
  );
}
