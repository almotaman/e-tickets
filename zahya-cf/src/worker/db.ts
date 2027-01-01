import { parseStoreBranchesJson } from '../shared/branches.ts';
import { isOfferExpired, validateMatchMode, validateTriggerType } from '../shared/igGrowth.ts';
import {
  cleanCurrencyCode,
  normalizeCurrencyModeInput,
  normalizeServicePricesInput,
} from '../shared/pricing.ts';
import type {
  Booking,
  BookingStatus,
  CurrencyCode,
  CurrencyMode,
  DepositStatus,
  IgAutomationRule,
  IgIceBreakerActionType,
  IgIceBreakerItem,
  LocationMode,
  PortfolioItem,
  Provider,
  PublicStaffMember,
  Service,
  StaffAssignmentMode,
  StorePermission,
  StoreRole,
  StoreTeamMember,
} from '../shared/types.ts';
import { resolveBuiltinRole, sanitizePermissions } from '../shared/staffAllocation.ts';

export interface ProviderRow {
  id: string;
  clerk_user_id?: string | null;
  slug: string;
  name: string;
  email: string;
  password_hash: string;
  tagline: string;
  business_type: string;
  logo_url: string;
  accent_color: string;
  studio_address: string;
  studio_maps_url: string;
  branches_json?: string;
  whatsapp_number: string;
  instagram_handle: string;
  instapay_handle: string;
  vodafone_cash_number: string;
  bankak_account: string;
  currency_mode: string;
  deposit_percent: number;
  require_deposit_receipt?: number;
  dm_menu_mode?: string;
  greeting_followup_minutes?: number;
  plan_tier?: string;
  pro_expires_at?: string;
  meta_pixel_id?: string;
  cancel_rescue_enabled?: number;
  cancel_rescue_incentive?: string;
  offers_home_service: number;
  open_hour: number;
  close_hour: number;
  working_days: string;
  service_categories: string;
  is_active: number;
  sync_version?: number;
  created_at: string;
  services_count?: number;
}

export interface ServiceRow {
  id: string;
  provider_id: string;
  title: string;
  category: string;
  duration_minutes: number;
  buffer_minutes: number;
  currency_mode: string;
  price_egp: number;
  price_sdg: number;
  prices_json?: string;
  original_prices_json?: string;
  item_type?: string;
  badge_label?: string;
  included_service_ids?: string;
  valid_until?: string;
  deposit_amount: number;
  image_url: string;
  description: string;
  staff_ids?: string;
  branch_ids?: string;
  is_active: number;
  sort_order: number;
}

export interface PortfolioRow {
  id: string;
  provider_id: string;
  service_id: string;
  service_ids: string;
  title: string;
  category: string;
  image_url: string;
  featured: number;
  sort_order: number;
}

export interface BookingRow {
  id: string;
  provider_id: string;
  clerk_user_id?: string | null;
  client_email?: string | null;
  service_id: string;
  service_ids: string;
  service_summary: string;
  client_name: string;
  client_whatsapp: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  location_mode: string;
  client_address: string;
  branch_id?: string;
  branch_name?: string;
  branch_address?: string;
  total_price: number;
  deposit_required: number;
  currency: string;
  receipt_url: string;
  deposit_status: string;
  booking_status: string;
  qr_token: string;
  qr_status: string;
  notes: string;
  ig_sender_id?: string;
  ig_username?: string;
  staff_member_id?: string;
  staff_member_name?: string;
  staff_assignment_mode?: string;
  cancelled_at?: string;
  cancelled_by?: string;
  cancellation_reason?: string;
  source_channel?: string;
  utm_campaign?: string;
  created_at: string;
  provider_name?: string;
  provider_slug?: string;
}

export interface StoreRoleRow {
  id: string;
  provider_id: string;
  name: string;
  permissions: string;
  is_staff_default: number;
  created_at: string;
}

export interface StoreTeamRow {
  id: string;
  provider_id: string;
  clerk_user_id: string | null;
  email: string;
  display_name: string;
  role_id: string;
  role_name: string;
  permissions: string;
  specialty: string;
  avatar_url: string;
  is_staff: number;
  service_ids: string;
  branch_ids?: string;
  is_active: number;
  sort_order: number;
  created_at: string;
  joined_at: string;
  invite_token?: string;
}

function safeJsonArray(raw: string, fallback: string[]): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return parsed.map((v) => String(v).trim()).filter(Boolean);
    }
  } catch {
    // Fallback below.
  }
  return fallback;
}

function cleanCurrencyMode(value: string): CurrencyMode {
  return normalizeCurrencyModeInput(value, 'EGP');
}

export function mapProviderRow(row: ProviderRow): Provider {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline,
    businessType: row.business_type || 'general',
    logoUrl: row.logo_url || '',
    accentColor: row.accent_color || '#8b5e68',
    studioAddress: row.studio_address || '',
    studioMapsUrl: row.studio_maps_url || '',
    branches: parseStoreBranchesJson(row.branches_json),
    whatsappNumber: row.whatsapp_number || '',
    instagramHandle: row.instagram_handle || '',
    instapayHandle: row.instapay_handle || '',
    vodafoneCashNumber: row.vodafone_cash_number || '',
    bankakAccount: row.bankak_account || '',
    currencyMode: cleanCurrencyMode(row.currency_mode),
    depositPercent: Number(row.deposit_percent) || 0,
    requireDepositReceipt: Boolean(row.require_deposit_receipt),
    dmMenuMode: row.dm_menu_mode === 'paged' ? 'paged' : 'chunked',
    greetingFollowupMinutes:
      row.greeting_followup_minutes === undefined || row.greeting_followup_minutes === null
        ? 5
        : Math.max(0, Math.min(1440, Math.round(Number(row.greeting_followup_minutes) || 0))),
    planTier: row.plan_tier === 'pro' ? 'pro' : 'free',
    proExpiresAt: row.pro_expires_at || '',
    metaPixelId: row.meta_pixel_id || '',
    cancelRescueEnabled: row.cancel_rescue_enabled === undefined ? true : Boolean(row.cancel_rescue_enabled),
    cancelRescueIncentive: row.cancel_rescue_incentive || '',
    offersHomeService: Boolean(row.offers_home_service),
    openHour: Number(row.open_hour) || 10,
    closeHour: Number(row.close_hour) || 22,
    workingDays: safeJsonArray(row.working_days, ['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday']),
    serviceCategories: safeJsonArray(row.service_categories, ['Makeup', 'Hair', 'Packages']),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    ...(row.services_count !== undefined ? { servicesCount: Number(row.services_count) || 0 } : {}),
  };
}

export function mapServiceRow(row: ServiceRow): Service {
  const mode = cleanCurrencyMode(row.currency_mode);
  const rawModeUpper = String(row.currency_mode || '').trim().toUpperCase();
  const modeCodes = new Set(
    rawModeUpper === 'BOTH'
      ? ['EGP', 'SDG']
      : mode.split(',').map((c) => cleanCurrencyCode(c)).filter(Boolean),
  );
  let rawPrices: Record<string, unknown> | undefined;
  if (typeof row.prices_json === 'string' && row.prices_json.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(row.prices_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rawPrices = parsed as Record<string, unknown>;
      }
    } catch {
      rawPrices = undefined;
    }
  }
  const hasEgpInJson = Boolean(rawPrices && 'EGP' in rawPrices);
  const hasSdgInJson = Boolean(rawPrices && 'SDG' in rawPrices);
  const legacyEgp = Number(row.price_egp) || 0;
  const legacySdg = Number(row.price_sdg) || 0;
  const normalized = normalizeServicePricesInput({
    prices: rawPrices,
    priceEgp: !hasEgpInJson && (legacyEgp > 0 || modeCodes.has('EGP')) ? legacyEgp : undefined,
    priceSdg: !hasSdgInJson && (legacySdg > 0 || modeCodes.has('SDG')) ? legacySdg : undefined,
  });
  let rawOriginalPrices: Record<string, unknown> | undefined;
  if (typeof row.original_prices_json === 'string' && row.original_prices_json.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(row.original_prices_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        rawOriginalPrices = parsed as Record<string, unknown>;
      }
    } catch {
      rawOriginalPrices = undefined;
    }
  }
  const normalizedOriginal = rawOriginalPrices
    ? normalizeServicePricesInput({ prices: rawOriginalPrices }).prices
    : {};
  const itemType = row.item_type === 'offer' ? 'offer' : 'service';
  return {
    id: row.id,
    providerId: row.provider_id,
    title: row.title,
    category: row.category || (itemType === 'offer' ? 'Offers' : 'General'),
    durationMinutes: Number(row.duration_minutes) || 60,
    bufferMinutes: Number(row.buffer_minutes) || 0,
    currencyMode: mode,
    priceEgp: normalized.priceEgp,
    priceSdg: normalized.priceSdg,
    prices: normalized.prices,
    ...(itemType === 'offer' || Object.keys(normalizedOriginal).length > 0
      ? { originalPrices: normalizedOriginal }
      : {}),
    itemType,
    badgeLabel: row.badge_label || '',
    includedServiceIds: safeJsonArray(row.included_service_ids || '[]', []),
    validUntil: row.valid_until || '',
    depositAmount: Number(row.deposit_amount) || 0,
    imageUrl: row.image_url || '',
    description: row.description || '',
    staffIds: safeJsonArray(row.staff_ids || '[]', []),
    branchIds: safeJsonArray(row.branch_ids || '[]', []),
    isActive: Boolean(row.is_active),
    sortOrder: Number(row.sort_order) || 0,
  };
}

export function splitServicesAndOffers(
  rows: readonly ServiceRow[],
  opts?: { todayYmd?: string; excludeExpiredOffers?: boolean },
): { services: Service[]; offers: Service[]; allItems: Service[] } {
  const mapped = rows.map(mapServiceRow);
  const services: Service[] = [];
  const offers: Service[] = [];
  for (const item of mapped) {
    if (item.itemType === 'offer') {
      if (opts?.excludeExpiredOffers && opts.todayYmd && isOfferExpired(item, opts.todayYmd)) {
        continue;
      }
      offers.push(item);
    } else {
      services.push(item);
    }
  }
  return { services, offers, allItems: mapped };
}

export function mapPortfolioRow(row: PortfolioRow): PortfolioItem {
  return {
    id: row.id,
    providerId: row.provider_id,
    serviceId: row.service_id || '',
    serviceIds: row.service_ids || '',
    title: row.title,
    category: row.category || 'General',
    imageUrl: row.image_url,
    featured: Boolean(row.featured),
    sortOrder: Number(row.sort_order) || 0,
  };
}

export function mapBookingRow(row: BookingRow): Booking {
  const cleanIgHandle = (row.ig_username || '').trim().replace(/^@+/, '');
  return {
    id: row.id,
    providerId: row.provider_id,
    serviceId: row.service_id,
    serviceIds: row.service_ids,
    serviceSummary: row.service_summary,
    clientName: row.client_name,
    clientWhatsapp: row.client_whatsapp,
    bookingDate: row.booking_date,
    startTime: row.start_time,
    endTime: row.end_time,
    locationMode: (row.location_mode === 'home' ? 'home' : 'studio') as LocationMode,
    clientAddress: row.client_address || '',
    ...(row.branch_id ? { branchId: row.branch_id } : {}),
    ...(row.branch_name ? { branchName: row.branch_name } : {}),
    ...(row.branch_address ? { branchAddress: row.branch_address } : {}),
    totalPrice: Number(row.total_price) || 0,
    depositRequired: Number(row.deposit_required) || 0,
    currency: cleanCurrencyCode(row.currency, 'EGP') as CurrencyCode,
    receiptUrl: row.receipt_url || '',
    depositStatus: (['unpaid', 'pending_review', 'verified', 'rejected'].includes(row.deposit_status)
      ? row.deposit_status
      : 'unpaid') as DepositStatus,
    bookingStatus: (['pending', 'confirmed', 'checked_in', 'completed', 'cancelled'].includes(row.booking_status)
      ? row.booking_status
      : 'pending') as BookingStatus,
    qrToken: row.qr_token,
    qrStatus: row.qr_status === 'used' ? 'used' : 'active',
    notes: row.notes || '',
    staffMemberId: row.staff_member_id || '',
    staffMemberName: row.staff_member_name || '',
    staffAssignmentMode: (row.staff_assignment_mode === 'preferred' ? 'preferred' : 'auto') as StaffAssignmentMode,
    ...(cleanIgHandle ? { igUsername: `@${cleanIgHandle}` } : {}),
    ...(row.ig_sender_id?.trim() ? { bookedViaInstagram: true } : {}),
    cancelledAt: row.cancelled_at || '',
    cancelledBy: (row.cancelled_by === 'client' || row.cancelled_by === 'admin' ? row.cancelled_by : '') as
      | 'client'
      | 'admin'
      | '',
    cancellationReason: row.cancellation_reason || '',
    ...(row.source_channel ? { sourceChannel: row.source_channel } : {}),
    ...(row.utm_campaign ? { utmCampaign: row.utm_campaign } : {}),
    createdAt: row.created_at,
    ...(row.provider_name ? { providerName: row.provider_name } : {}),
    ...(row.provider_slug ? { providerSlug: row.provider_slug } : {}),
  };
}

export function mapStoreRoleRow(row: StoreRoleRow): StoreRole {
  return {
    id: row.id,
    providerId: row.provider_id,
    name: row.name,
    permissions: sanitizePermissions(safeJsonArray(row.permissions, [])),
    isStaffDefault: Boolean(row.is_staff_default),
    isBuiltin: false,
    createdAt: row.created_at,
  };
}

export function resolveMemberEffectivePermissions(
  row: Pick<StoreTeamRow, 'role_id' | 'permissions'>,
  customRolesById?: Map<string, StoreRole>,
): { roleName?: string; permissions: StorePermission[] } {
  const custom = customRolesById?.get(row.role_id);
  if (custom) {
    return { roleName: custom.name, permissions: custom.permissions };
  }
  const builtin = resolveBuiltinRole(row.role_id);
  if (builtin) {
    return { roleName: builtin.name, permissions: builtin.permissions };
  }
  return { permissions: sanitizePermissions(safeJsonArray(row.permissions, [])) };
}

export function mapStoreTeamRow(
  row: StoreTeamRow,
  customRolesById?: Map<string, StoreRole>,
): StoreTeamMember {
  const resolved = resolveMemberEffectivePermissions(row, customRolesById);
  return {
    id: row.id,
    providerId: row.provider_id,
    clerkUserId: row.clerk_user_id || '',
    email: row.email || '',
    displayName: row.display_name,
    roleId: row.role_id,
    roleName: resolved.roleName || row.role_name || 'Staff',
    permissions: resolved.permissions,
    specialty: row.specialty || '',
    avatarUrl: row.avatar_url || '',
    isStaff: Boolean(row.is_staff),
    isActive: Boolean(row.is_active),
    branchIds: safeJsonArray(row.branch_ids || '[]', []),
    sortOrder: Number(row.sort_order) || 0,
    createdAt: row.created_at,
    joinedAt: row.joined_at || '',
    inviteToken: row.invite_token || '',
  };
}

export function mapPublicStaffMember(
  row: StoreTeamRow,
  customRolesById?: Map<string, StoreRole>,
): PublicStaffMember {
  const resolved = resolveMemberEffectivePermissions(row, customRolesById);
  return {
    id: row.id,
    displayName: row.display_name,
    roleName: resolved.roleName || row.role_name || 'Staff',
    specialty: row.specialty || '',
    avatarUrl: row.avatar_url || '',
    branchIds: safeJsonArray(row.branch_ids || '[]', []),
    sortOrder: Number(row.sort_order) || 0,
  };
}

export interface IgAutomationRuleRow {
  id: string;
  provider_id: string;
  store_slug: string;
  trigger_type: string;
  rule_name: string;
  target_post_id: string;
  target_post_label: string;
  match_mode: string;
  keywords: string;
  linked_offer_id: string;
  reply_dm_text: string;
  public_comment_reply: string;
  cta_button_label: string;
  priority: number;
  is_active: number;
  trigger_count: number;
  last_triggered_at: string;
  created_at: string;
  updated_at: string;
}

export function mapIgAutomationRuleRow(row: IgAutomationRuleRow): IgAutomationRule {
  return {
    id: row.id,
    providerId: row.provider_id,
    storeSlug: row.store_slug,
    triggerType: validateTriggerType(row.trigger_type),
    ruleName: row.rule_name || '',
    targetPostId: row.target_post_id || '',
    targetPostLabel: row.target_post_label || '',
    matchMode: validateMatchMode(row.match_mode),
    keywords: row.keywords || '',
    linkedOfferId: row.linked_offer_id || '',
    replyDmText: row.reply_dm_text || '',
    publicCommentReply: row.public_comment_reply || '',
    ctaButtonLabel: row.cta_button_label || '',
    priority: Number(row.priority) || 0,
    isActive: Boolean(row.is_active),
    triggerCount: Number(row.trigger_count) || 0,
    lastTriggeredAt: row.last_triggered_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface IgIceBreakerRow {
  id: string;
  provider_id: string;
  store_slug: string;
  sort_order: number;
  question: string;
  action_type: string;
  linked_offer_id: string;
  custom_reply_text: string;
  payload_key: string;
  is_active: number;
  updated_at: string;
}

export function mapIgIceBreakerRow(row: IgIceBreakerRow): IgIceBreakerItem {
  const validActions: readonly IgIceBreakerActionType[] = [
    'open_menu',
    'show_catalog',
    'offer',
    'inquiry',
    'cancel',
    'custom_reply',
  ];
  const actionType: IgIceBreakerActionType = validActions.includes(row.action_type as IgIceBreakerActionType)
    ? (row.action_type as IgIceBreakerActionType)
    : 'open_menu';
  return {
    id: row.id,
    sortOrder: Number(row.sort_order) || 0,
    question: row.question || '',
    actionType,
    linkedOfferId: row.linked_offer_id || '',
    customReplyText: row.custom_reply_text || '',
    payloadKey: row.payload_key || '',
    isActive: Boolean(row.is_active),
    updatedAt: row.updated_at || '',
  };
}
