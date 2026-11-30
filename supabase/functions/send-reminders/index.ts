import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const STEPS = [
  { col: "sent_60", min: 60, label: "dans 1 heure" },
  { col: "sent_30", min: 30, label: "dans 30 minutes" },
  { col: "sent_5", min: 5, label: "dans 5 minutes" },
] as const;

function fmt(d: Date) {
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
}

Deno.serve(async () => {
  const { data: cfg } = await supabase.from("app_config").select("key,value");
  const c = Object.fromEntries((cfg ?? []).map((r) => [r.key, r.value]));
  webpush.setVapidDetails(c.vapid_subject, c.vapid_public, c.vapid_private);

  const now = Date.now();
  const horizon = new Date(now + 61 * 60_000).toISOString();
  const { data: rows, error } = await supabase
    .from("push_subs")
    .select("booking_id, subscription, sent_60, sent_30, sent_5, bookings!inner(name, starts_at)")
    .gt("bookings.starts_at", new Date(now).toISOString())
    .lte("bookings.starts_at", horizon)
    .or("sent_60.eq.false,sent_30.eq.false,sent_5.eq.false");
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 });

  let sent = 0;
  for (const r of rows ?? []) {
    const b = (r as any).bookings;
    const start = new Date(b.starts_at);
    const minsLeft = (start.getTime() - now) / 60_000;
    // the smallest threshold already reached that has not been sent
    const due = STEPS.filter((s) => minsLeft <= s.min && !(r as any)[s.col]);
    if (!due.length) continue;
    const step = due[due.length - 1];
    const update: Record<string, boolean> = {};
    for (const s of due) update[s.col] = true;
    await supabase.from("push_subs").update(update).eq("booking_id", r.booking_id);

    const payload = JSON.stringify({
      title: "🙏 Ton créneau de prière",
      body: `${b.name}, ton créneau de ${fmt(start)} commence ${step.label}.`,
      tag: `priere-${r.booking_id}`,
    });
    try {
      await webpush.sendNotification(r.subscription, payload, { TTL: 600, urgency: "high" });
      sent++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) {
        await supabase.from("push_subs").delete().eq("booking_id", r.booking_id);
      }
      console.error("push failed", e?.statusCode, e?.body);
    }
  }
  return new Response(JSON.stringify({ checked: rows?.length ?? 0, sent }), {
    headers: { "Content-Type": "application/json" },
  });
});
