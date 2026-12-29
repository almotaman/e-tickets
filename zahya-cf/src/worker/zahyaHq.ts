import { buildZahyaHqDestinations, ZAHYA_HQ_PROVIDER_ID, ZAHYA_HQ_STORE_SLUG } from '../shared/zahyaHq.ts';
import type { AuthedProviderResult } from './clerkAuth.ts';
import type { ProviderRow } from './db.ts';

export function buildZahyaHqProviderRow(): ProviderRow {
  return {
    id: ZAHYA_HQ_PROVIDER_ID,
    clerk_user_id: null,
    slug: ZAHYA_HQ_STORE_SLUG,
    name: 'Zahya',
    email: 'almotamanabdalbagy@gmail.com',
    password_hash: 'clerk_managed',
    tagline: 'Launch your booking page & Instagram automations in minutes.',
    business_type: 'saas',
    logo_url: '',
    accent_color: '#171717',
    studio_address: 'Cairo & Online',
    studio_maps_url: '',
    whatsapp_number: '',
    instagram_handle: '',
    instapay_handle: '',
    vodafone_cash_number: '',
    bankak_account: '',
    currency_mode: 'EGP',
    deposit_percent: 0,
    require_deposit_receipt: 0,
    dm_menu_mode: 'chunked',
    greeting_followup_minutes: 0,
    plan_tier: 'pro',
    pro_expires_at: '2099-12-31T00:00:00.000Z',
    meta_pixel_id: '',
    offers_home_service: 0,
    open_hour: 9,
    close_hour: 23,
    working_days: JSON.stringify(['Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
    service_categories: JSON.stringify(['Onboarding', 'Pro Plan', 'Demo']),
    is_active: 1,
    sync_version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

export function buildZahyaHqAuth(email: string, clerkUserId: string): AuthedProviderResult {
  return {
    clerkUserId,
    email,
    provider: buildZahyaHqProviderRow(),
    authSource: 'clerk',
    accessType: 'owner',
    roleName: 'Founder',
    permissions: [
      'view_schedule',
      'manage_bookings',
      'manage_services',
      'manage_portfolio',
      'manage_settings',
      'manage_team',
    ],
    teamMember: null,
  };
}

export function getZahyaHqVirtualOffers() {
  return buildZahyaHqDestinations();
}
