import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dispatchCentralWaForBookingEvent,
  handleCentralWaInboundWebhook,
  handleSuperadminCentralWaRoutes,
  saveCentralWaConfig,
} from './centralWa.ts';
import type { BookingRow, ProviderRow, ServiceRow } from './db.ts';

function createCentralWaMockDb(seed: {
  provider: ProviderRow;
  services: ServiceRow[];
  bookings: BookingRow[];
}) {
  let configRow: Record<string, unknown> | null = null;
  const dispatches: Array<Record<string, unknown>> = [];
  const sessions = new Map<string, Record<string, unknown>>();
  const reviews: Array<Record<string, unknown>> = [];
  const optouts = new Set<string>();
  const { provider, services, bookings } = seed;

  const db = {
    prepare(sql: string) {
      const norm = sql.replace(/\s+/g, ' ').trim();
      const makeRunner = (params: unknown[]) => ({
        async first<T>() {
          if (norm.includes('FROM central_wa_config')) return configRow as unknown as T;
          if (norm.includes('FROM central_wa_optouts')) {
            return (optouts.has(String(params[0])) ? { phone: String(params[0]) } : null) as unknown as T;
          }
          if (norm.includes('FROM central_wa_dispatches WHERE booking_id = ? AND step_id = ?')) {
            return (
              dispatches.find(
                (d) => d.booking_id === params[0] && d.step_id === params[1] && d.status === 'sent',
              ) ?? null
            ) as unknown as T;
          }
          if (norm.includes('FROM central_wa_sessions WHERE phone = ?')) {
            return (sessions.get(String(params[0])) ?? null) as unknown as T;
          }
          if (norm.includes('FROM bookings WHERE id = ?')) {
            return (bookings.find((b) => b.id === params[0]) ?? null) as unknown as T;
          }
          if (norm.includes('FROM providers WHERE id = ?')) {
            return (provider.id === params[0] ? provider : null) as unknown as T;
          }
          return null as unknown as T;
        },
        async all<T>() {
          if (norm.includes('SELECT DISTINCT recipient_phone FROM central_wa_dispatches')) {
            const phones = [
              ...new Set(
                dispatches
                  .filter((d) => d.status === 'sent' && d.category !== 'SERVICE_FREE')
                  .map((d) => String(d.recipient_phone)),
              ),
            ];
            return { results: phones.map((recipient_phone) => ({ recipient_phone })) as unknown as T[] };
          }
          if (norm.includes('FROM services WHERE provider_id = ?')) {
            return { results: services.filter((s) => s.provider_id === params[0]) as unknown as T[] };
          }
          if (norm.includes('FROM bookings WHERE provider_id = ? AND booking_date = ?')) {
            return {
              results: bookings.filter(
                (b) =>
                  b.provider_id === params[0] &&
                  b.booking_date === params[1] &&
                  b.booking_status !== 'cancelled' &&
                  b.id !== params[2],
              ) as unknown as T[],
            };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (norm.startsWith('INSERT INTO central_wa_config')) {
            configRow = {
              id: 'default',
              zernio_account_id: params[0],
              zernio_profile_id: params[1],
              phone_display: params[2],
              enabled: params[3],
              meta_daily_tier: params[4],
              cf_paid_plan: params[5],
              usd_to_egp: params[6],
              steps_json: params[7],
              flows_json: params[8],
              last_rate_limit: params[9],
              last_rate_remaining: params[10],
              last_rate_reset: params[11],
              last_cron_at: params[12],
              last_cron_subrequests: params[13],
              last_cron_sent: params[14],
              updated_at: params[15],
            };
          } else if (norm.startsWith('INSERT INTO central_wa_dispatches')) {
            dispatches.push({
              id: params[0],
              booking_id: params[1],
              provider_id: params[2],
              store_slug: params[3],
              recipient_phone: params[4],
              step_id: params[5],
              template_name: params[6],
              category: params[7],
              country_code: params[8],
              estimated_cost_usd: params[9],
              status: params[10],
              external_message_id: params[11],
              error_text: params[12],
              created_at: params[13],
            });
          } else if (norm.startsWith('INSERT INTO central_wa_sessions')) {
            sessions.set(String(params[0]), {
              phone: params[0],
              booking_id: params[1],
              provider_id: params[2],
              store_slug: params[3],
              flow_state: 'idle',
              draft_date: '',
              review_id: '',
              preferred_lang: params[4],
              window_expires_at: '',
              updated_at: params[5],
            });
          } else if (norm.startsWith('UPDATE central_wa_sessions SET')) {
            const existing = sessions.get(String(params[5]));
            if (existing) {
              existing.flow_state = params[0];
              existing.draft_date = params[1];
              existing.review_id = params[2];
              existing.window_expires_at = params[3];
              existing.updated_at = params[4];
            }
          } else if (norm.startsWith('INSERT INTO booking_reviews')) {
            reviews.push({
              id: params[0],
              booking_id: params[1],
              provider_id: params[2],
              store_slug: params[3],
              client_name: params[4],
              client_phone: params[5],
              service_summary: params[6],
              rating_bucket: params[7],
              rating_score: params[8],
              comment_text: '',
              status: 'awaiting_comment',
              created_at: params[9],
              updated_at: params[10],
            });
          } else if (norm.startsWith('UPDATE booking_reviews SET comment_text = ?')) {
            const rev = reviews.find((r) => r.id === params[2]);
            if (rev) {
              rev.comment_text = params[0];
              rev.status = 'submitted';
              rev.updated_at = params[1];
            }
          } else if (norm.startsWith('UPDATE bookings SET booking_date = ?')) {
            const bk = bookings.find((b) => b.id === params[4]);
            if (bk) {
              bk.booking_date = String(params[0]);
              bk.start_time = String(params[1]);
              bk.end_time = String(params[2]);
              bk.notes = String(params[3]);
            }
          }
          return { success: true };
        },
      });
      return {
        ...makeRunner([]),
        bind(...params: unknown[]) {
          return makeRunner(params);
        },
      };
    },
  } as unknown as D1Database;

  return { db, dispatches, sessions, reviews };
}

test('Central WhatsApp engine dispatches Utility QR template, offers store owner Cancel Rescue incentive in free 24h window, reschedules, and collects branched Reviews', async () => {
  const provider: ProviderRow = {
    id: 'prv_cwa_1',
    slug: 'noura-studio',
    name: 'Atelier Noura',
    email: 'noura@example.com',
    password_hash: 'clerk_managed',
    tagline: '',
    business_type: 'salon',
    logo_url: '',
    accent_color: '#1c1917',
    studio_address: 'Zamalek, Cairo',
    studio_maps_url: 'https://maps.app.goo.gl/nouraPin',
    whatsapp_number: '201012345678',
    instagram_handle: 'noura',
    instapay_handle: '',
    vodafone_cash_number: '',
    bankak_account: '',
    currency_mode: 'EGP',
    deposit_percent: 0,
    plan_tier: 'pro',
    pro_expires_at: '2027-06-01T00:00:00.000Z',
    cancel_rescue_enabled: 1,
    cancel_rescue_incentive: '15% off your rescheduled visit',
    offers_home_service: 0,
    open_hour: 10,
    close_hour: 20,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday","Friday"]',
    service_categories: '["Hair"]',
    is_active: 1,
    created_at: '2027-01-01T00:00:00.000Z',
  };
  const service: ServiceRow = {
    id: 'svc_cwa_1',
    provider_id: provider.id,
    title: 'Silk Blowout',
    category: 'Hair',
    duration_minutes: 60,
    buffer_minutes: 0,
    currency_mode: 'EGP',
    price_egp: 600,
    price_sdg: 0,
    deposit_amount: 0,
    image_url: '',
    description: '',
    staff_ids: '[]',
    is_active: 1,
    sort_order: 0,
  };
  const booking: BookingRow = {
    id: 'bk_cwa_1',
    provider_id: provider.id,
    service_id: service.id,
    service_ids: service.id,
    service_summary: 'Silk Blowout',
    client_name: 'Salma',
    client_whatsapp: '01099887766',
    booking_date: '2027-01-05',
    start_time: '14:00',
    end_time: '15:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 600,
    deposit_required: 0,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'unpaid',
    booking_status: 'confirmed',
    qr_token: 'qr_cwa_token_1',
    qr_status: 'active',
    notes: '',
    created_at: '2027-01-01T10:00:00.000Z',
  };

  const { db, dispatches, reviews } = createCentralWaMockDb({
    provider,
    services: [service],
    bookings: [booking],
  });

  await saveCentralWaConfig(db, {
    zernioAccountId: 'acc_zahya_central_wa',
    enabled: true,
    metaDailyTier: 250,
  });

  const sentTemplates: Array<{ to: string; template: Record<string, unknown> }> = [];
  const freeReplies: Array<{ text: string; buttons?: unknown[] }> = [];
  const hooks = {
    nowIso: '2027-01-01T12:00:00.000Z',
    sendTemplate: async (req: { accountId: string; to: string; template: Record<string, unknown> }) => {
      sentTemplates.push({ to: req.to, template: req.template });
      return { ok: true, externalMessageId: `wamid_tpl_${sentTemplates.length}` };
    },
    sendFreeReply: async (req: { text: string; buttons?: unknown[] }) => {
      freeReplies.push({ text: req.text, buttons: req.buttons });
      return { ok: true, externalMessageId: `wamid_free_${freeReplies.length}` };
    },
  };

  // 1. Dispatch QR confirmation template
  const r1 = await dispatchCentralWaForBookingEvent(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    booking,
    provider,
    'booking_confirmed_qr',
    hooks,
  );
  assert.equal(r1.sent, true);
  assert.equal(sentTemplates.length, 1);
  assert.equal(sentTemplates[0].to, '+201099887766');
  assert.equal(dispatches[0].estimated_cost_usd, 0.0036);

  // Dedupe: second call for same (booking, step) skips cleanly
  const r1Dup = await dispatchCentralWaForBookingEvent(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    booking,
    provider,
    'booking_confirmed_qr',
    hooks,
  );
  assert.equal(r1Dup.sent, false);
  assert.equal(r1Dup.reason, 'already_dispatched');

  // 2. Client taps Cancel on reminder -> gets Store Owner's custom 15% Cancel Rescue offer FREE ($0.00)
  const cancelTap = await handleCentralWaInboundWebhook(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    {
      accountId: 'acc_zahya_central_wa',
      conversationId: 'thr_1',
      senderPhone: '+201099887766',
      text: 'إلغاء الحجز ❌',
      nowIso: '2027-01-04T12:00:00.000Z',
    },
    async () => {},
    hooks,
  );
  assert.equal(cancelTap.handled, true);
  assert.equal(cancelTap.action, 'cancel_rescue_offered');
  assert.match(freeReplies[freeReplies.length - 1].text, /15% off your rescheduled visit/);

  // 3. Client accepts Reschedule & picks new date + time -> booking updated & rescue offer saved in notes
  const reschedTap = await handleCentralWaInboundWebhook(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    {
      accountId: 'acc_zahya_central_wa',
      conversationId: 'thr_1',
      senderPhone: '+201099887766',
      text: 'نقل الموعد بالعرض 🎁',
      payloadId: 'CWA_RESCUE_RESCHEDULE',
      nowIso: '2027-01-04T12:01:00.000Z',
    },
    async () => {},
    hooks,
  );
  assert.equal(reschedTap.action, 'reschedule_dates_sent');

  const pickDate = await handleCentralWaInboundWebhook(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    {
      accountId: 'acc_zahya_central_wa',
      conversationId: 'thr_1',
      senderPhone: '+201099887766',
      text: '2027-01-07',
      payloadId: 'CWA_DATE:2027-01-07',
      nowIso: '2027-01-04T12:02:00.000Z',
    },
    async () => {},
    hooks,
  );
  assert.equal(pickDate.action, 'reschedule_slots_sent');

  const pickTime = await handleCentralWaInboundWebhook(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    {
      accountId: 'acc_zahya_central_wa',
      conversationId: 'thr_1',
      senderPhone: '+201099887766',
      text: '16:00',
      payloadId: 'CWA_TIME:16:00',
      nowIso: '2027-01-04T12:03:00.000Z',
    },
    async () => {},
    hooks,
  );
  assert.equal(pickTime.action, 'reschedule_saved');
  assert.equal(booking.booking_date, '2027-01-07');
  assert.equal(booking.start_time, '16:00');
  assert.match(booking.notes, /15% off your rescheduled visit/);

  // 4. Client taps "Amazing" on post-visit review -> gets free 24h follow-up + Google Maps link, then comment saved!
  const revTap = await handleCentralWaInboundWebhook(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    {
      accountId: 'acc_zahya_central_wa',
      conversationId: 'thr_1',
      senderPhone: '+201099887766',
      text: 'ممتازة ⭐',
      nowIso: '2027-01-07T19:00:00.000Z',
    },
    async () => {},
    hooks,
  );
  assert.equal(revTap.action, 'review_amazing_prompted');
  assert.match(freeReplies[freeReplies.length - 1].text, /nouraPin/);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].rating_score, 5);

  const revComment = await handleCentralWaInboundWebhook(
    db,
    { ZERNIO_API_KEY: 'k' },
    'https://www.zahya.tech',
    {
      accountId: 'acc_zahya_central_wa',
      conversationId: 'thr_1',
      senderPhone: '+201099887766',
      text: 'Best blowout and super clean studio!',
      nowIso: '2027-01-07T19:02:00.000Z',
    },
    async () => {},
    hooks,
  );
  assert.equal(revComment.action, 'review_comment_saved');
  assert.equal(reviews[0].status, 'submitted');
  assert.equal(reviews[0].comment_text, 'Best blowout and super clean studio!');
});

test('Superadmin central WA routes use Zernio v1 profiles, hosted connect, sync, lowercase template upsert/version fallback, inbox/conversations send, and custom button labels', async () => {
  const provider: ProviderRow = {
    id: 'prv_cwa_2',
    slug: 'noura-v1',
    name: 'Noura V1',
    email: 'noura2@example.com',
    password_hash: 'clerk_managed',
    tagline: '',
    business_type: 'salon',
    logo_url: '',
    accent_color: '#1c1917',
    studio_address: 'Cairo',
    studio_maps_url: '',
    whatsapp_number: '201012345678',
    instagram_handle: '',
    instapay_handle: '',
    vodafone_cash_number: '',
    bankak_account: '',
    currency_mode: 'EGP',
    deposit_percent: 0,
    plan_tier: 'pro',
    pro_expires_at: '2028-01-01T00:00:00.000Z',
    cancel_rescue_enabled: 1,
    cancel_rescue_incentive: 'Free brow tint',
    offers_home_service: 0,
    open_hour: 10,
    close_hour: 20,
    working_days: '["Saturday","Sunday","Monday","Tuesday","Wednesday","Thursday","Friday"]',
    service_categories: '["Hair"]',
    is_active: 1,
    created_at: '2027-01-01T00:00:00.000Z',
  };
  const booking: BookingRow = {
    id: 'bk_cwa_2',
    provider_id: provider.id,
    service_id: 'svc_2',
    service_ids: 'svc_2',
    service_summary: 'Haircut',
    client_name: 'Mona',
    client_whatsapp: '+201055566677',
    booking_date: '2027-02-01',
    start_time: '13:00',
    end_time: '14:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 400,
    deposit_required: 0,
    currency: 'EGP',
    receipt_url: '',
    deposit_status: 'unpaid',
    booking_status: 'confirmed',
    qr_token: 'qr_live_abc',
    qr_status: 'active',
    notes: '',
    created_at: '2027-01-01T10:00:00.000Z',
  };
  const { db } = createCentralWaMockDb({ provider, services: [], bookings: [booking] });

  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();
    const parsedBody =
      typeof init?.body === 'string' && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url, method, body: parsedBody });
    const makeRes = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json', 'RateLimit-Limit': '60', 'RateLimit-Remaining': '59' },
      });

    if (url.endsWith('/v1/profiles') && method === 'GET') {
      return makeRes({ profiles: [] });
    }
    if (url.endsWith('/v1/profiles') && method === 'POST') {
      return makeRes({ profile: { id: 'prof_central_1' } }, 201);
    }
    if (url.includes('/v1/connect/whatsapp?')) {
      return makeRes({ authUrl: 'https://zernio.com/hosted/wa-connect' });
    }
    if (url.includes('/v1/accounts?limit=50')) {
      return makeRes({
        accounts: [
          { id: 'acc_wa_99', platform: 'whatsapp', profileId: 'prof_central_1', phoneNumber: '+201000000099', displayName: 'Zahya HQ' },
        ],
      });
    }
    if (url.includes('/v1/whatsapp/templates?accountId=')) {
      return makeRes({
        templates: [{ id: 't1', name: 'zahya_appointment_reminder', language: 'ar', status: 'PENDING', category: 'UTILITY', components: [] }],
      });
    }
    if (url.includes('/v1/whatsapp/templates/zahya_appointment_reminder') && method === 'PATCH') {
      // Simulate Meta rejecting PATCH on PENDING template -> should auto-version!
      return makeRes({ error: 'Cannot edit template while PENDING' }, 400);
    }
    if (url.endsWith('/v1/whatsapp/templates') && method === 'POST') {
      return makeRes({ status: 'PENDING', template: { name: parsedBody?.name } }, 201);
    }
    if (url.endsWith('/v1/inbox/conversations') && method === 'POST') {
      return makeRes({ id: 'conv_wa_1', message: { id: 'wamid_live_1' } }, 201);
    }
    return makeRes({ error: 'unexpected_url', url }, 404);
  }) as typeof fetch;

  try {
    // 1. Connect auto-creates /v1/profiles and calls GET /v1/connect/whatsapp with signup=hosted
    const connectRes = await handleSuperadminCentralWaRoutes(
      new Request('https://www.zahya.tech/api/superadmin/central-wa/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onboarding: 'api' }),
      }),
      { DB: db, ZERNIO_API_KEY: 'test_key' },
      '/api/superadmin/central-wa/connect',
      'POST',
    );
    assert.equal(connectRes?.status, 200);
    const connectJson = (await connectRes!.json()) as { authUrl?: string; profileId?: string };
    assert.equal(connectJson.authUrl, 'https://zernio.com/hosted/wa-connect');
    assert.equal(connectJson.profileId, 'prof_central_1');
    assert.ok(calls.some((c) => c.url.includes('/v1/connect/whatsapp?') && c.url.includes('signup=hosted') && c.url.includes('profileId=prof_central_1')));

    // 2. Sync connection links accountId + phoneDisplay + turns enabled=true
    const syncRes = await handleSuperadminCentralWaRoutes(
      new Request('https://www.zahya.tech/api/superadmin/central-wa/sync-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: 'acc_wa_99', profileId: 'prof_central_1' }),
      }),
      { DB: db, ZERNIO_API_KEY: 'test_key' },
      '/api/superadmin/central-wa/sync-connection',
      'POST',
    );
    assert.equal(syncRes?.status, 200);
    const syncJson = (await syncRes!.json()) as { config: { zernioAccountId: string; phoneDisplay: string; enabled: boolean } };
    assert.equal(syncJson.config.zernioAccountId, 'acc_wa_99');
    assert.equal(syncJson.config.phoneDisplay, '+201000000099');
    assert.equal(syncJson.config.enabled, true);

    // 3. Upsert step when PATCH fails auto-versions to zahya_appointment_reminder_v2 with lowercase components & custom button
    const upsertRes = await handleSuperadminCentralWaRoutes(
      new Request('https://www.zahya.tech/api/superadmin/central-wa/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'upsert_step',
          stepId: 'step_appointment_reminder',
          templateLang: 'ar',
          bodyText: 'Hi {{1}} at {{2}} for {{3}} on {{4}} at {{5}}',
          buttons: [
            { type: 'quick_reply', text: 'I will come' },
            { type: 'quick_reply', text: 'Change day' },
            { type: 'quick_reply', text: 'Drop booking' },
          ],
        }),
      }),
      { DB: db, ZERNIO_API_KEY: 'test_key' },
      '/api/superadmin/central-wa/templates',
      'POST',
    );
    assert.equal(upsertRes?.status, 200);
    const upsertJson = (await upsertRes!.json()) as { ok: boolean; templateName: string; action: string };
    assert.equal(upsertJson.ok, true);
    assert.equal(upsertJson.templateName, 'zahya_appointment_reminder_v2');
    assert.equal(upsertJson.action, 'versioned');
    const postTplCall = calls.find((c) => c.url.endsWith('/v1/whatsapp/templates') && c.method === 'POST');
    assert.ok(postTplCall);
    assert.equal((postTplCall!.body!.components as Array<Record<string, unknown>>)[0].type, 'body');
    assert.equal((postTplCall!.body!.components as Array<Record<string, unknown>>)[1].type, 'buttons');

    // 4. Live outbound dispatch hits POST /v1/inbox/conversations with digits-only participantId + exact templateParams
    const liveDispatch = await dispatchCentralWaForBookingEvent(
      db,
      { ZERNIO_API_KEY: 'test_key' },
      'https://www.zahya.tech',
      booking,
      provider,
      'booking_confirmed_qr',
    );
    assert.equal(liveDispatch.sent, true);
    const sendCall = calls.find((c) => c.url.endsWith('/v1/inbox/conversations') && c.method === 'POST');
    assert.ok(sendCall);
    assert.equal(sendCall!.body!.participantId, '201055566677');
    assert.equal(sendCall!.body!.templateName, 'zahya_qr_confirm');
    assert.equal((sendCall!.body!.templateParams as string[]).length, 6);
    assert.equal((sendCall!.body!.templateParams as string[])[5], 'qr_live_abc');

    // 5. Test send auto-populates templateParams
    const testSendRes = await handleSuperadminCentralWaRoutes(
      new Request('https://www.zahya.tech/api/superadmin/central-wa/test-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '01055566677', templateName: 'zahya_qr_confirm', language: 'ar' }),
      }),
      { DB: db, ZERNIO_API_KEY: 'test_key' },
      '/api/superadmin/central-wa/test-send',
      'POST',
    );
    assert.equal(testSendRes?.status, 200);

    // 6. Custom edited Quick Reply button label ("Drop booking") triggers Cancel Rescue offer!
    const customCancelTap = await handleCentralWaInboundWebhook(
      db,
      { ZERNIO_API_KEY: 'test_key' },
      'https://www.zahya.tech',
      {
        accountId: 'acc_wa_99',
        conversationId: 'conv_wa_1',
        senderPhone: '+201055566677',
        text: 'Drop booking',
        nowIso: '2027-01-31T10:00:00.000Z',
      },
      async () => {},
      {
        nowIso: '2027-01-31T10:00:00.000Z',
        sendFreeReply: async () => ({ ok: true, externalMessageId: 'free_1' }),
      },
    );
    assert.equal(customCancelTap.action, 'cancel_rescue_offered');
    assert.match(customCancelTap.replyText || '', /Free brow tint/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
