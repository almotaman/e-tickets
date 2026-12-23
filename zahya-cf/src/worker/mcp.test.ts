import assert from 'node:assert/strict';
import test from 'node:test';
import { extractBearerToken, hasStorePermission, verifyClerkJwt } from './clerkAuth.ts';
import {
  MCP_TOOLS,
  handleMcpRequest,
  handleProtectedResourceMetadata,
  runTool,
} from './mcp.ts';
import {
  evaluateReceiptAgainstBooking,
  isOpenAiMcpClient,
  normalizeArabicDigits,
} from './receiptVision.ts';
import type { ProviderRow } from './db.ts';

test('extractBearerToken parses case-insensitive Bearer headers cleanly', () => {
  const req1 = new Request('https://zahya-lite.zakertkgym.workers.dev/mcp', {
    headers: { Authorization: 'bearer abc.def.ghi' },
  });
  assert.equal(extractBearerToken(req1), 'abc.def.ghi');

  const req2 = new Request('https://zahya-lite.zakertkgym.workers.dev/mcp');
  assert.equal(extractBearerToken(req2), '');
});

test('verifyClerkJwt rejects malformed tokens without throwing', async () => {
  const result = await verifyClerkJwt('not-a-jwt', {
    issuer: 'https://full-pony-4810.clerk.accounts.dev',
  });
  assert.equal(result, null);
});

test('handleProtectedResourceMetadata returns RFC 9728 metadata for Clerk OAuth', async () => {
  const req = new Request('https://zahya-lite.zakertkgym.workers.dev/.well-known/oauth-protected-resource/mcp');
  const res = handleProtectedResourceMetadata(req, {
    CLERK_ISSUER: 'https://full-pony-4810.clerk.accounts.dev',
    CLERK_MCP_RESOURCE_URL: 'https://zahya-lite.zakertkgym.workers.dev/mcp',
  });

  assert.equal(res.status, 200);
  const json = (await res.json()) as {
    resource: string;
    authorization_servers: string[];
    bearer_methods_supported: string[];
  };
  assert.equal(json.resource, 'https://zahya-lite.zakertkgym.workers.dev/mcp');
  assert.deepEqual(json.authorization_servers, ['https://full-pony-4810.clerk.accounts.dev']);
  assert.deepEqual(json.bearer_methods_supported, ['header']);

  const reqCustom = new Request('https://www.zahya.tech/.well-known/oauth-protected-resource/mcp');
  const resCustom = handleProtectedResourceMetadata(reqCustom, {
    CLERK_ISSUER: 'https://full-pony-4810.clerk.accounts.dev',
    CLERK_MCP_RESOURCE_URL: 'https://www.zahya.tech/mcp',
  });
  assert.equal(resCustom.status, 200);
  const jsonCustom = (await resCustom.json()) as { resource: string };
  assert.equal(jsonCustom.resource, 'https://www.zahya.tech/mcp');
});

test('handleMcpRequest rejects unauthenticated requests with RFC 9728 WWW-Authenticate challenge', async () => {
  const req = new Request('https://zahya-lite.zakertkgym.workers.dev/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });

  const dummyDb = {
    prepare() {
      throw new Error('DB should not be queried for unauthenticated MCP requests');
    },
  } as unknown as D1Database;

  const res = await handleMcpRequest(
    req,
    {
      DB: dummyDb,
      AUTH_SECRET: 'test-secret',
      CLERK_ISSUER: 'https://full-pony-4810.clerk.accounts.dev',
      CLERK_MCP_RESOURCE_URL: 'https://zahya-lite.zakertkgym.workers.dev/mcp',
    },
    async () => {},
  );

  assert.equal(res.status, 401);
  assert.equal(
    res.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://zahya-lite.zakertkgym.workers.dev/.well-known/oauth-protected-resource/mcp", scope="openid profile email"',
  );
});

test('all MCP tools define titles and Anthropic/OpenAI safety annotations', () => {
  assert.equal(MCP_TOOLS.length, 10);
  for (const tool of MCP_TOOLS) {
    assert.ok(tool.title && tool.title.length >= 3, `Missing title on ${tool.name}`);
    assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
    assert.equal(typeof tool.annotations.readOnlyHint, 'boolean', `Missing readOnlyHint on ${tool.name}`);
    assert.equal(typeof tool.annotations.destructiveHint, 'boolean', `Missing destructiveHint on ${tool.name}`);
  }
  const receiptTool = MCP_TOOLS.find((t) => t.name === 'validate_booking_receipt');
  assert.ok(receiptTool);
  assert.equal(receiptTool.annotations.readOnlyHint, true);
  assert.equal(receiptTool.annotations.destructiveHint, false);
});

const SAMPLE_PROVIDER_ROW: ProviderRow = {
  id: 'prv_test_1',
  clerk_user_id: 'user_1',
  slug: 'saha-studio',
  name: 'Saha Beauty Atelier',
  email: 'owner@example.com',
  password_hash: 'hash',
  tagline: '',
  business_type: 'salon',
  logo_url: '',
  accent_color: '#8b5e68',
  studio_address: 'Cairo',
  studio_maps_url: '',
  whatsapp_number: '201286667988',
  instagram_handle: '@saha',
  instapay_handle: 'saha@instapay',
  vodafone_cash_number: '01280249587',
  bankak_account: '4122522 almotaman',
  currency_mode: 'BOTH',
  deposit_percent: 30,
  offers_home_service: 1,
  open_hour: 10,
  close_hour: 22,
  working_days: '["Saturday","Sunday"]',
  service_categories: '["Bridal"]',
  is_active: 1,
  sync_version: 1,
  created_at: '2026-12-18T00:00:00Z',
};

test('normalizeArabicDigits converts Eastern Arabic and Persian numerals accurately', () => {
  assert.equal(normalizeArabicDigits('٥٠٠.٥٠ جنيه'), '500.50 جنيه');
  assert.equal(normalizeArabicDigits('۰۱۲۸۰۲۴۹۵۸۷'), '01280249587');
});

test('evaluateReceiptAgainstBooking catches valid, underpaid, wrong recipient, and non-receipt images', () => {
  const baseBooking = {
    id: 'bk_1',
    providerId: 'prv_test_1',
    serviceId: 'svc_1',
    serviceIds: 'svc_1',
    serviceSummary: 'Bridal Glam',
    clientName: 'Salma',
    clientWhatsapp: '201000000000',
    bookingDate: '2026-12-22',
    startTime: '14:00',
    endTime: '15:00',
    locationMode: 'studio' as const,
    clientAddress: '',
    totalPrice: 2000,
    depositRequired: 500,
    currency: 'EGP' as const,
    receiptUrl: '/api/media/m_12345678',
    depositStatus: 'pending_review' as const,
    bookingStatus: 'pending' as const,
    qrToken: 'qr_1',
    qrStatus: 'active' as const,
    staffMemberId: '',
    staffMemberName: '',
    staffAssignmentMode: 'auto' as const,
    notes: '',
    createdAt: '2026-12-18T00:00:00Z',
  };
  const provider = {
    id: 'prv_test_1',
    slug: 'saha-studio',
    name: 'Saha Beauty Atelier',
    tagline: '',
    businessType: 'salon',
    logoUrl: '',
    accentColor: '#8b5e68',
    studioAddress: 'Cairo',
    studioMapsUrl: '',
    whatsappNumber: '201286667988',
    instagramHandle: '@saha',
    instapayHandle: 'saha@instapay',
    vodafoneCashNumber: '01280249587',
    bankakAccount: '4122522 almotaman',
    currencyMode: 'BOTH' as const,
    depositPercent: 30,
    offersHomeService: true,
    openHour: 10,
    closeHour: 22,
    workingDays: ['Saturday'],
    serviceCategories: ['Bridal'],
    isActive: true,
    createdAt: '2026-12-18T00:00:00Z',
  };

  const valid = evaluateReceiptAgainstBooking(baseBooking, provider, {
    status: 'ok',
    model: '@cf/meta/llama-4-scout-17b-16e-instruct',
    extraction: {
      isReceiptImage: true,
      paymentApp: 'instapay',
      transferStatusText: 'Successful Transfer',
      extractedAmount: 500,
      extractedCurrency: 'EGP',
      recipientShown: 'saha@instapay',
      senderShown: 'Salma',
      transactionRef: 'IPN9981',
      transactionTimestamp: '2026-12-18 14:10',
      notes: 'InstaPay completed transfer.',
      redFlags: [],
      confidence: 0.96,
    },
  });
  assert.equal(valid.verdict, 'valid');
  assert.equal(valid.recommendedAction, 'confirm');

  const underpaid = evaluateReceiptAgainstBooking(baseBooking, provider, {
    status: 'ok',
    model: '@cf/meta/llama-4-scout-17b-16e-instruct',
    extraction: {
      isReceiptImage: true,
      paymentApp: 'vodafone_cash',
      transferStatusText: 'تم التحويل بنجاح',
      extractedAmount: 250,
      extractedCurrency: 'EGP',
      recipientShown: '+20 128 024 9587',
      senderShown: null,
      transactionRef: 'VF221',
      transactionTimestamp: null,
      notes: '',
      redFlags: [],
      confidence: 0.92,
    },
  });
  assert.equal(underpaid.verdict, 'mismatch');
  assert.equal(underpaid.checks.amountStatus, 'underpaid');
  assert.equal(underpaid.checks.recipientMatch, true);

  const wrongRecipient = evaluateReceiptAgainstBooking(baseBooking, provider, {
    status: 'ok',
    model: '@cf/meta/llama-4-scout-17b-16e-instruct',
    extraction: {
      isReceiptImage: true,
      paymentApp: 'vodafone_cash',
      transferStatusText: 'Success',
      extractedAmount: 500,
      extractedCurrency: 'EGP',
      recipientShown: '01099998888',
      senderShown: null,
      transactionRef: null,
      transactionTimestamp: null,
      notes: '',
      redFlags: [],
      confidence: 0.91,
    },
  });
  assert.equal(wrongRecipient.verdict, 'mismatch');
  assert.equal(wrongRecipient.checks.recipientMatch, false);

  const selfie = evaluateReceiptAgainstBooking(baseBooking, provider, {
    status: 'ok',
    model: '@cf/meta/llama-4-scout-17b-16e-instruct',
    extraction: {
      isReceiptImage: false,
      paymentApp: 'not_receipt',
      transferStatusText: null,
      extractedAmount: null,
      extractedCurrency: null,
      recipientShown: null,
      senderShown: null,
      transactionRef: null,
      transactionTimestamp: null,
      notes: 'Portrait selfie.',
      redFlags: ['Not a payment receipt'],
      confidence: 0.99,
    },
  });
  assert.equal(selfie.verdict, 'invalid_not_receipt');
  assert.equal(selfie.recommendedAction, 'reject_receipt');
});

test('validate_booking_receipt loads receipt from D1, runs AI vision, and adapts image block for Claude/Gemini vs ChatGPT', async () => {
  // Minimal valid PNG header + bytes
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const bookingRow = {
    id: 'bk_receipt_test',
    provider_id: 'prv_test_1',
    clerk_user_id: null,
    client_email: '',
    service_id: 'svc_1',
    service_ids: 'svc_1',
    service_summary: 'Bridal Glam',
    client_name: 'Nora',
    client_whatsapp: '201112223334',
    booking_date: '2026-12-23',
    start_time: '16:00',
    end_time: '17:00',
    location_mode: 'studio',
    client_address: '',
    total_price: 1500,
    deposit_required: 500,
    currency: 'SDG',
    receipt_url: '/api/media/m_valid12345',
    deposit_status: 'pending_review',
    booking_status: 'pending',
    qr_token: 'qr_nora',
    qr_status: 'active',
    notes: '',
    created_at: '2026-12-18T10:00:00Z',
  };

  const mockDb = {
    prepare(sql: string) {
      return {
        bind() {
          return {
            async first<T>() {
              if (sql.includes('FROM bookings')) return bookingRow as unknown as T;
              if (sql.includes('FROM media')) {
                return { mime_type: 'image/png', data: pngBytes } as unknown as T;
              }
              return null;
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const mockAi = {
    async run() {
      return {
        response: JSON.stringify({
          isReceiptImage: true,
          paymentApp: 'bankak',
          transferStatusText: 'تمت العملية بنجاح',
          extractedAmount: 500,
          extractedCurrency: 'SDG',
          recipientShown: '4122522 ALMOTAMAN',
          senderShown: 'Nora',
          transactionRef: 'BK-4421',
          transactionTimestamp: '2026-12-18 10:05',
          notes: 'Bankak successful receipt.',
          redFlags: [],
          confidence: 0.94,
        }),
        usage: { neurons: 3.5 },
      };
    },
  };

  const env = {
    DB: mockDb,
    AI: mockAi,
    AUTH_SECRET: 'test-secret',
  };

  // Claude / Gemini UA receives BOTH text validation AND raw MCP image block
  assert.equal(isOpenAiMcpClient('Claude-User'), false);
  const claudeResult = await runTool(
    'validate_booking_receipt',
    { bookingId: 'bk_receipt_test' },
    SAMPLE_PROVIDER_ROW,
    'https://zahya-lite.zakertkgym.workers.dev',
    env,
    async () => {},
    { userAgent: 'Claude-User' },
  );
  assert.equal(claudeResult.isError, undefined);
  assert.equal(claudeResult.content.length, 2);
  assert.equal(claudeResult.content[0].type, 'text');
  assert.equal(claudeResult.content[1].type, 'image');
  assert.equal(claudeResult._meta?.['openai/outputTemplate'], 'ui://zahya/receipt-validator.html');
  assert.equal((claudeResult.structuredContent?.validation as { verdict: string }).verdict, 'valid');

  // ChatGPT / OpenAI MCP UA omits raw image content block (uses structuredContent + ui:// widget instead)
  assert.equal(isOpenAiMcpClient('openai-mcp/1.0.0'), true);
  const gptResult = await runTool(
    'validate_booking_receipt',
    { bookingId: 'bk_receipt_test' },
    SAMPLE_PROVIDER_ROW,
    'https://zahya-lite.zakertkgym.workers.dev',
    env,
    async () => {},
    { userAgent: 'openai-mcp/1.0.0' },
  );
  assert.equal(gptResult.content.length, 1);
  assert.equal(gptResult.content[0].type, 'text');
  assert.equal((gptResult.structuredContent?.validation as { verdict: string }).verdict, 'valid');
  assert.equal(
    gptResult.structuredContent?.receiptFullUrl,
    'https://zahya-lite.zakertkgym.workers.dev/api/media/m_valid12345',
  );
});

test('update_store_settings persists requireDepositReceipt toggle accurately', async () => {
  let boundParams: unknown[] = [];
  const updatedRow: ProviderRow = {
    ...SAMPLE_PROVIDER_ROW,
    require_deposit_receipt: 1,
  };
  const mockDb = {
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          if (sql.includes('UPDATE providers')) boundParams = params;
          return {
            async run() {
              return { success: true };
            },
            async first<T>() {
              return updatedRow as unknown as T;
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const res = await runTool(
    'update_store_settings',
    { requireDepositReceipt: true },
    SAMPLE_PROVIDER_ROW,
    'https://www.zahya.tech',
    { DB: mockDb, AUTH_SECRET: 'test-secret' },
    async () => {},
  );
  assert.equal(res.isError, undefined);
  assert.equal(boundParams[7], 1);
  const parsed = JSON.parse((res.content[0] as { type: 'text'; text: string }).text) as {
    updated: boolean;
    store: { requireDepositReceipt?: boolean };
  };
  assert.equal(parsed.updated, true);
  assert.equal(parsed.store.requireDepositReceipt, true);
});

test('hasStorePermission and MCP runTool enforce custom role RBAC cleanly', async () => {
  assert.equal(hasStorePermission({ accessType: 'owner', permissions: [] }, 'manage_team'), true);
  assert.equal(hasStorePermission({ accessType: 'team', permissions: ['view_schedule'] }, 'manage_settings'), false);
  assert.equal(hasStorePermission({ accessType: 'team', permissions: ['view_schedule'] }, 'view_schedule'), true);

  const dummyDb = {
    prepare() {
      throw new Error('DB should not run when MCP permission is denied');
    },
  } as unknown as D1Database;

  // Staff role (view_schedule only) cannot update store settings via MCP
  const denied = await runTool(
    'update_store_settings',
    { requireDepositReceipt: false },
    SAMPLE_PROVIDER_ROW,
    'https://www.zahya.tech',
    { DB: dummyDb, AUTH_SECRET: 'test-secret' },
    async () => {},
    { permissions: ['view_schedule'] },
  );
  assert.equal(denied.isError, true);
  assert.match((denied.content[0] as { text: string }).text, /does not have permission/i);

  // Manager role is allowed manage_settings, Receptionist is not
  assert.equal(
    hasStorePermission({ accessType: 'team', permissions: ['view_schedule', 'manage_bookings', 'manage_settings'] }, 'manage_settings'),
    true,
  );
  assert.equal(
    hasStorePermission({ accessType: 'team', permissions: ['view_schedule', 'manage_bookings'] }, 'manage_services'),
    false,
  );

  // Staff role IS allowed to view schedule via list_bookings
  const listDb = {
    prepare() {
      return {
        bind() {
          return {
            async all() {
              return { results: [] };
            },
            async run() {
              return { success: true, meta: { changes: 0 } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

  const allowed = await runTool(
    'list_bookings',
    {},
    SAMPLE_PROVIDER_ROW,
    'https://www.zahya.tech',
    { DB: listDb, AUTH_SECRET: 'test-secret' },
    async () => {},
    { permissions: ['view_schedule'] },
  );
  assert.equal(allowed.isError, undefined);
});
