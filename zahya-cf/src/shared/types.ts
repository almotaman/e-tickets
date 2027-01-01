export type CurrencyCode = string;
export type CurrencyMode = string;
export type DmMenuMode = 'chunked' | 'paged';
export type PlanTier = 'free' | 'pro';
export type ProPaymentMethod = 'instapay' | 'vodafone_cash' | 'bankak';
export type ProUpgradeStatus = 'pending' | 'approved' | 'rejected';
export type LocationMode = 'studio' | 'home';
export type DepositStatus = 'unpaid' | 'pending_review' | 'verified' | 'rejected';
export type BookingStatus = 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled';
export type StaffAssignmentMode = 'auto' | 'preferred';
export type StorePermission =
  | 'view_schedule'
  | 'manage_bookings'
  | 'manage_services'
  | 'manage_portfolio'
  | 'manage_settings'
  | 'manage_team';

export interface StoreRole {
  id: string;
  providerId: string;
  name: string;
  permissions: StorePermission[];
  isStaffDefault: boolean;
  isBuiltin?: boolean;
  createdAt: string;
}

export interface StaffWorkloadStats {
  todayBookings: number;
  todayMinutes: number;
  weekBookings: number;
  weekMinutes: number;
}

export interface StoreBranch {
  id: string;
  name: string;
  address: string;
  mapsUrl: string;
  phone: string;
  openHour?: number | null;
  closeHour?: number | null;
  workingDays?: string[];
  isActive: boolean;
  sortOrder: number;
}

export interface StoreTeamMember {
  id: string;
  providerId: string;
  clerkUserId: string;
  email: string;
  displayName: string;
  roleId: string;
  roleName: string;
  permissions: StorePermission[];
  specialty: string;
  avatarUrl: string;
  isStaff: boolean;
  isActive: boolean;
  branchIds?: string[];
  sortOrder: number;
  createdAt: string;
  joinedAt: string;
  inviteToken: string;
  workload?: StaffWorkloadStats;
}

export interface PublicTeamInvitePreview {
  storeName: string;
  storeSlug: string;
  storeLogoUrl: string;
  storeAccentColor: string;
  memberName: string;
  roleName: string;
  specialty: string;
  isStaff: boolean;
  permissions: StorePermission[];
  alreadyJoined: boolean;
  isPaused: boolean;
}

export interface PublicStaffMember {
  id: string;
  displayName: string;
  roleName: string;
  specialty: string;
  avatarUrl: string;
  branchIds?: string[];
  sortOrder: number;
}

export interface StoreAccessInfo {
  isOwner: boolean;
  roleName: string;
  permissions: StorePermission[];
  memberId: string | null;
  displayName: string;
}

export interface Provider {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  businessType: string;
  logoUrl: string;
  accentColor: string;
  studioAddress: string;
  studioMapsUrl: string;
  branches?: StoreBranch[];
  whatsappNumber: string;
  instagramHandle: string;
  instapayHandle: string;
  vodafoneCashNumber: string;
  bankakAccount: string;
  currencyMode: CurrencyMode;
  depositPercent: number;
  requireDepositReceipt?: boolean;
  dmMenuMode?: DmMenuMode;
  greetingFollowupMinutes?: number;
  planTier?: PlanTier;
  proExpiresAt?: string;
  metaPixelId?: string;
  cancelRescueEnabled?: boolean;
  cancelRescueIncentive?: string;
  offersHomeService: boolean;
  openHour: number;
  closeHour: number;
  workingDays: string[];
  serviceCategories: string[];
  isActive: boolean;
  createdAt: string;
  servicesCount?: number;
}

export type ServiceItemType = 'service' | 'offer';

export interface Service {
  id: string;
  providerId: string;
  title: string;
  category: string;
  durationMinutes: number;
  bufferMinutes: number;
  currencyMode: CurrencyMode;
  priceEgp: number;
  priceSdg: number;
  prices?: Record<string, number>;
  originalPrices?: Record<string, number>;
  itemType?: ServiceItemType;
  badgeLabel?: string;
  includedServiceIds?: string[];
  validUntil?: string;
  depositAmount: number;
  imageUrl: string;
  description: string;
  staffIds: string[];
  branchIds?: string[];
  isActive: boolean;
  sortOrder: number;
}

export interface PortfolioItem {
  id: string;
  providerId: string;
  serviceId: string;
  serviceIds: string;
  title: string;
  category: string;
  imageUrl: string;
  featured: boolean;
  sortOrder: number;
}

export interface Booking {
  id: string;
  providerId: string;
  serviceId: string;
  serviceIds: string;
  serviceSummary: string;
  clientName: string;
  clientWhatsapp: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  locationMode: LocationMode;
  clientAddress: string;
  branchId?: string;
  branchName?: string;
  branchAddress?: string;
  totalPrice: number;
  depositRequired: number;
  currency: CurrencyCode;
  receiptUrl: string;
  depositStatus: DepositStatus;
  bookingStatus: BookingStatus;
  qrToken: string;
  qrStatus: 'active' | 'used';
  notes: string;
  staffMemberId: string;
  staffMemberName: string;
  staffAssignmentMode: StaffAssignmentMode;
  igUsername?: string;
  bookedViaInstagram?: boolean;
  cancelledAt?: string;
  cancelledBy?: 'client' | 'admin' | '';
  cancellationReason?: string;
  sourceChannel?: string;
  utmCampaign?: string;
  createdAt: string;
  providerName?: string;
  providerSlug?: string;
}

export interface TimeSlotOption {
  startTime: string;
  endTime: string;
  available: boolean;
}

export interface SuperadminStats {
  totalStores: number;
  liveStores: number;
  pausedStores: number;
  totalServices: number;
  totalPhotos: number;
  totalBookings: number;
  activeBookings: number;
  proUpgradesWaiting: number;
  revenueEgp: number;
  revenueSdg: number;
  revenueByCurrency?: Record<string, number>;
}

export interface SuperadminStoreSummary extends Provider {
  ownerEmail: string;
  planTier: PlanTier;
  proExpiresAt?: string;
  servicesCount: number;
  photosCount: number;
  bookingsCount: number;
  revenueEgp: number;
  revenueSdg: number;
  revenueByCurrency?: Record<string, number>;
  clerkLinked: boolean;
}

export interface ProBillingSettings {
  priceEgp: number;
  instapayHandle: string;
  vodafoneCashNumber: string;
  bankakAccount: string;
  bankakAccountName: string;
  paymentNotes: string;
  updatedBy?: string;
  updatedAt?: string;
}

export interface ProUpgradeRequest {
  id: string;
  providerId: string;
  storeSlug: string;
  storeName: string;
  ownerEmail: string;
  submittedByEmail: string;
  planTier: 'pro';
  amountEgp: number;
  paymentMethod: ProPaymentMethod;
  senderReference: string;
  receiptUrl: string;
  notes: string;
  status: ProUpgradeStatus;
  reviewNote: string;
  reviewedBy: string;
  reviewedAt: string;
  createdAt: string;
}

export interface SuperadminTeamMember {
  id: string;
  email: string;
  role: 'owner' | 'team';
  note: string;
  addedBy: string;
  createdAt: string;
  protected: boolean;
}

export interface SiteConfig {
  brandName: string;
  brandLogoUrl: string;
  browserTitle: string;
  accentColor: string;
  headerCtaLabel: string;
  heroEyebrow: string;
  heroTitle: string;
  heroHighlight: string;
  heroSubtitle: string;
  heroPrimaryCta: string;
  heroSecondaryCta: string;
  directoryEyebrow: string;
  directoryTitle: string;
  feature1Title: string;
  feature1Desc: string;
  feature2Title: string;
  feature2Desc: string;
  feature3Title: string;
  feature3Desc: string;
  footerText: string;
}

export interface SuperadminOverviewResponse {
  viewer: {
    email: string;
    clerkUserId: string;
    role: 'owner' | 'team';
  };
  stats: SuperadminStats;
  stores: SuperadminStoreSummary[];
  team: SuperadminTeamMember[];
  siteConfig?: SiteConfig;
  billingSettings?: ProBillingSettings;
  proUpgradeRequests?: ProUpgradeRequest[];
}

export type DmChannelPlatform = 'instagram' | 'whatsapp';

export const WHATSAPP_FREE_MONTHLY_LIMIT = 1000;

export interface WhatsAppQuotaSummary {
  monthlyLimit: number;
  usedCount: number;
  remainingCount: number;
  overageCount: number;
  zahyaLoggedUsed: number;
  metaReportedUsed: number | null;
  activeConversationsMonth: number;
  periodMonth: string;
  periodStart: string;
  resetsAt: string;
  syncedAt: string;
  source: 'meta_and_zahya' | 'meta_analytics' | 'zahya_log';
  qualityRating: string;
  messagingLimitTier: string;
  metaCost: number;
  metaCurrency: string;
}

export interface InstagramConnectionStatus {
  platform?: DmChannelPlatform;
  connected: boolean;
  status: 'not_connected' | 'connecting' | 'connected' | 'disconnected';
  igHandle: string;
  connectedAt: string;
  updatedAt: string;
  whatsappQuota?: WhatsAppQuotaSummary;
}

export interface DmThreadMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  senderRole: 'client' | 'bot' | 'staff' | 'phone_app' | 'note';
  senderName: string;
  bodyText: string;
  createdAt: string;
}

export type CrmInboxQueue = 'needs_human' | 'bot_active' | 'booked_resolved' | 'all';

export type CrmCategoryTag =
  | 'complaint'
  | 'question'
  | 'no_reply'
  | 'staff_handoff'
  | 'booked'
  | 'cancel_reschedule'
  | 'booking_flow';

export interface CrmLinkedBookingSummary {
  id: string;
  serviceSummary: string;
  bookingDate: string;
  startTime: string;
  endTime: string;
  bookingStatus: BookingStatus;
  depositStatus: DepositStatus;
  totalPrice: number;
  currency: CurrencyCode;
  qrToken: string;
  branchName?: string;
}

export interface CrmConversationItem extends DmHandoffThread {
  queue: Exclude<CrmInboxQueue, 'all'>;
  categoryTag: CrmCategoryTag;
  journeyStageLabel: string;
  crmStatus: string;
  crmTags: string[];
  assignedTeamMemberId: string;
  assignedStaffName: string;
  unreadCount: number;
  lastInboundAt: string;
  windowExpiresAt: string;
  draftFlowMode: string;
  linkedBookingId: string;
  linkedBooking: CrmLinkedBookingSummary | null;
}

export interface CrmInboxResponse {
  isPro: boolean;
  conversations: CrmConversationItem[];
  counts: {
    needsHuman: number;
    botActive: number;
    bookedResolved: number;
    all: number;
    unreadTotal: number;
    whatsappCount: number;
    instagramCount: number;
  };
  connectedChannels: {
    instagram: InstagramConnectionStatus;
    whatsapp: InstagramConnectionStatus;
  };
}

export interface DmHandoffThread {
  id: string;
  storeSlug: string;
  platform?: DmChannelPlatform;
  senderId: string;
  threadId: string;
  state: string;
  senderName: string;
  senderUsername: string;
  lastMessageText: string;
  handoffReason: string;
  alertType?: 'human_handoff' | 'greeting_no_reply' | '';
  greetingSentAt?: string;
  followupTriggeredAt?: string;
  draftServiceId: string;
  draftDate: string;
  draftTime: string;
  handoffPaused: boolean;
  lastMessageAt: string;
  recentMessages?: DmThreadMessage[];
}

export type DmTemplateKey =
  | 'welcome_menu'
  | 'booking_link_dm'
  | 'btn_book'
  | 'btn_inquiry'
  | 'btn_cancel'
  | 'btn_open_qr'
  | 'btn_open_location'
  | 'inquiry_prompt'
  | 'complaint_prompt'
  | 'booking_submitted_dm'
  | 'qr_confirm_dm'
  | 'greeting'
  | 'ask_date'
  | 'ask_time'
  | 'confirm_booking'
  | 'deposit_instructions'
  | 'booked_confirmation'
  | 'closing_thanks'
  | 'handoff_reply';

export type DmTemplateLang = 'ar' | 'en';

export type DynamicServiceToken = `service_${number}` | `service_${number}_price`;

export type DmTemplateToken =
  | 'client_name'
  | 'store_name'
  | 'services_list'
  | 'dates_list'
  | 'slots_list'
  | 'service_name'
  | 'date'
  | 'time'
  | 'total'
  | 'deposit_amount'
  | 'payment_handles'
  | 'check_in_url'
  | DynamicServiceToken;

export interface DmTemplateDescriptor {
  key: DmTemplateKey;
  labelEn: string;
  labelAr: string;
  descriptionEn: string;
  descriptionAr: string;
  maxLength: number;
  activeServiceCount?: number;
  allowedTokens: Array<{ token: DmTemplateToken; labelEn: string; labelAr: string }>;
  criticalTokens: DmTemplateToken[];
  defaults: { en: string; ar: string };
  overrides: {
    en: { bodyText: string; updatedAt: string } | null;
    ar: { bodyText: string; updatedAt: string } | null;
  };
}

export interface DmTemplateActiveServiceSample {
  index: number;
  title: string;
  priceLabelEn: string;
  priceLabelAr: string;
}

export interface DmTemplatePreviewContext {
  clientName: string;
  storeName: string;
  serviceName: string;
  activeServices?: DmTemplateActiveServiceSample[];
  servicesListEn: string;
  servicesListAr: string;
  datesListEn: string;
  datesListAr: string;
  slotsList: string;
  date: string;
  time: string;
  total: string;
  depositAmountEn: string;
  depositAmountAr: string;
  depositRequired: boolean;
  paymentHandlesEn: string;
  paymentHandlesAr: string;
  checkInUrl: string;
}

export interface DmTemplatesApiResponse {
  storeSlug: string;
  dmMenuMode?: DmMenuMode;
  templates: DmTemplateDescriptor[];
  previewContext: DmTemplatePreviewContext;
}

export type IgAutomationTriggerType = 'comment' | 'story_reply';
export type IgAutomationMatchMode = 'any' | 'contains' | 'exact';

export interface IgAutomationRule {
  id: string;
  providerId: string;
  storeSlug: string;
  triggerType: IgAutomationTriggerType;
  ruleName: string;
  targetPostId: string;
  targetPostLabel: string;
  matchMode: IgAutomationMatchMode;
  keywords: string;
  linkedOfferId: string;
  replyDmText: string;
  publicCommentReply: string;
  ctaButtonLabel: string;
  priority: number;
  isActive: boolean;
  triggerCount: number;
  lastTriggeredAt: string;
  createdAt: string;
  updatedAt: string;
}

export type IgIceBreakerActionType =
  | 'open_menu'
  | 'show_catalog'
  | 'offer'
  | 'inquiry'
  | 'cancel'
  | 'custom_reply';

export interface IgIceBreakerItem {
  id: string;
  sortOrder: number;
  question: string;
  actionType: IgIceBreakerActionType;
  linkedOfferId: string;
  customReplyText: string;
  payloadKey: string;
  isActive: boolean;
  updatedAt?: string;
}

export interface IgRecentPostSummary {
  id: string;
  platformPostId: string;
  caption: string;
  commentCount: number;
  permalink: string;
  mediaUrl: string;
  createdAt: string;
}

export interface IgGrowthStateResponse {
  isProActive: boolean;
  isConnected: boolean;
  igHandle: string;
  accountId: string;
  webhookCommentEnabled: boolean;
  webhookStatusNote: string;
  rules: IgAutomationRule[];
  iceBreakers: IgIceBreakerItem[];
}

export interface AnalyticsFunnelStep {
  key: string;
  label: string;
  count: number;
  pctOfStart: number;
  dropOffFromPrevPct: number;
}

export interface AnalyticsSourceStat {
  sourceChannel: string;
  label: string;
  views: number;
  visitors: number;
  bookings: number;
  conversionPct: number;
  revenueByCurrency: Record<string, number>;
}

export interface AnalyticsClickStat {
  targetLabel: string;
  eventType: string;
  clicks: number;
}

export interface AnalyticsExitStat {
  stepName: string;
  pagePath: string;
  exits: number;
  avgDurationMs: number;
  avgScrollPct: number;
}

export interface AnalyticsSessionSummary {
  sessionId: string;
  storeSlug: string;
  sourceChannel: string;
  utmCampaign: string;
  deviceType: string;
  country: string;
  city: string;
  startedAt: string;
  lastStep: string;
  converted: boolean;
  totalDurationMs: number;
  maxScrollPct: number;
  events: Array<{
    eventType: string;
    stepName: string;
    targetLabel: string;
    offsetSeconds: number;
  }>;
}

export interface AdminAnalyticsResponse {
  range: string;
  isPro: boolean;
  metaPixelId: string;
  basic: {
    totalViews: number;
    uniqueVisitors: number;
    totalBookings: number;
    confirmedBookings: number;
    cancelledBookings: number;
    conversionRatePct: number;
    revenueByCurrency: Record<string, number>;
    topBookedServices: Array<{ title: string; count: number; revenue: number; currency: string }>;
    dailySeries: Array<{ date: string; views: number; bookings: number }>;
  };
  proInsights: {
    trafficSources: AnalyticsSourceStat[];
    bookingFunnel: AnalyticsFunnelStep[];
    topClicks: AnalyticsClickStat[];
    exitSteps: AnalyticsExitStat[];
    devices: Array<{ deviceType: string; sessions: number; bookings: number }>;
    locations: Array<{ label: string; sessions: number }>;
    igAutomationRoi: {
      activeRules: number;
      ruleTriggers: number;
      igBookings: number;
      igRevenueByCurrency: Record<string, number>;
    };
    recentSessions: AnalyticsSessionSummary[];
  } | null;
}

export interface SuperadminAnalyticsResponse {
  range: string;
  kpis: {
    totalViews: number;
    uniqueVisitors: number;
    storeSignups: number;
    activeProStores: number;
    totalBookings: number;
    completedBookingsRatePct: number;
    gmvByCurrency: Record<string, number>;
    estimatedMonthlyProEgp: number;
  };
  saasOnboardingFunnel: AnalyticsFunnelStep[];
  platformCustomerFunnel: AnalyticsFunnelStep[];
  trafficSources: AnalyticsSourceStat[];
  utmCampaigns: Array<{ campaign: string; source: string; views: number; signups: number; bookings: number }>;
  storeBreakdown: Array<{
    slug: string;
    name: string;
    planTier: string;
    views: number;
    bookingStarts: number;
    bookings: number;
    conversionPct: number;
    topExitStep: string;
  }>;
  clickHotspots: AnalyticsClickStat[];
  exitHotspots: AnalyticsExitStat[];
  devices: Array<{ deviceType: string; sessions: number; bookings: number }>;
  locations: Array<{ label: string; sessions: number }>;
  recentSessions: AnalyticsSessionSummary[];
}

export type CentralWaStepTrigger =
  | 'booking_pending'
  | 'booking_confirmed_qr'
  | 'appointment_reminder'
  | 'post_visit_review';

export interface CentralWaTemplateButton {
  type: 'quick_reply' | 'url';
  text: string;
  url?: string;
}

export interface CentralWaAutomationStep {
  id: string;
  trigger: CentralWaStepTrigger;
  label: string;
  enabled: boolean;
  sortOrder: number;
  offsetMinutes: number;
  templateName: string;
  templateLang: 'ar' | 'en';
  category: 'UTILITY' | 'MARKETING';
  bodyText?: string;
  buttons?: CentralWaTemplateButton[];
}

export interface CentralWaFlowTemplates {
  cancelRescueOfferAr: string;
  cancelRescueOfferEn: string;
  cancelConfirmedAr: string;
  cancelConfirmedEn: string;
  confirmThanksAr: string;
  confirmThanksEn: string;
  reviewAmazingFollowupAr: string;
  reviewAmazingFollowupEn: string;
  reviewFineFollowupAr: string;
  reviewFineFollowupEn: string;
  reviewFeedbackFollowupAr: string;
  reviewFeedbackFollowupEn: string;
  reviewSavedThanksAr: string;
  reviewSavedThanksEn: string;
}

export interface CentralWaConfig {
  zernioAccountId: string;
  zernioProfileId: string;
  phoneDisplay: string;
  enabled: boolean;
  metaDailyTier: number;
  cfPaidPlan: boolean;
  usdToEgp: number;
  steps: CentralWaAutomationStep[];
  flows: CentralWaFlowTemplates;
  lastRateLimit: number;
  lastRateRemaining: number;
  lastRateReset: string;
  lastCronAt: string;
  lastCronSubrequests: number;
  lastCronSent: number;
  updatedAt: string;
}

export interface CentralWaRemoteTemplate {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
  bodyText: string;
  buttons?: CentralWaTemplateButton[];
}

export interface CentralWaDispatchLogItem {
  id: string;
  bookingId: string;
  storeSlug: string;
  recipientPhone: string;
  stepId: string;
  templateName: string;
  category: string;
  countryCode: string;
  estimatedCostUsd: number;
  status: string;
  errorText: string;
  createdAt: string;
}

export interface CentralWaLimitsSnapshot {
  meta: {
    todayUniqueRecipients: number;
    dailyTier: number;
    rolling30dDelivered: number;
    monthUtilityCount: number;
    monthMarketingCount: number;
    monthFreeRepliesCount: number;
    monthEstimatedUsd: number;
    monthEstimatedEgp: number;
  };
  zernio: {
    monthTotalOutbound: number;
    freeMonthlyLimit: number;
    projectedOverageUsd: number;
    rateLimit: number;
    rateRemaining: number;
    rateReset: string;
  };
  cloudflare: {
    paidPlan: boolean;
    cronSubrequestLimit: number;
    lastCronAt: string;
    lastCronSubrequests: number;
    lastCronSent: number;
  };
  clerk: {
    storeAccountsCount: number;
    freeMruLimit: number;
  };
  storeUsage: Array<{
    storeSlug: string;
    storeName: string;
    sentCount: number;
    estimatedUsd: number;
    estimatedEgp: number;
  }>;
}

export interface BookingReviewItem {
  id: string;
  bookingId: string;
  providerId: string;
  storeSlug: string;
  clientName: string;
  clientPhone: string;
  serviceSummary: string;
  ratingBucket: 'amazing' | 'fine' | 'feedback';
  ratingScore: number;
  commentText: string;
  status: 'awaiting_comment' | 'submitted';
  createdAt: string;
  updatedAt: string;
}

export interface AdminReviewsResponse {
  reviews: BookingReviewItem[];
  summary: {
    total: number;
    averageScore: number;
    amazingCount: number;
    fineCount: number;
    feedbackCount: number;
  };
}
