import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Crown,
  Gift,
  Instagram,
  Lock,
  MessageCircle,
  MessageSquareText,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DmMessageEditorCard } from './DmMessageEditorCard.tsx';
import {
  buildDefaultIgRuleDmText,
  IG_RULE_PRESETS,
  MAX_IG_ICE_BREAKERS,
  MAX_IG_RULE_DM_LEN,
  MAX_ICE_BREAKER_QUESTION_LEN,
  renderIgRuleDmText,
  resolveRuleOfferPriceInfo,
} from '../../shared/igGrowth.ts';
import { PRO_PLAN_PRICE_EGP } from '../../shared/proPlan.ts';
import type {
  IgAutomationMatchMode,
  IgAutomationRule,
  IgAutomationTriggerType,
  IgGrowthStateResponse,
  IgIceBreakerActionType,
  IgIceBreakerItem,
  IgRecentPostSummary,
  Provider,
  Service,
} from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type GrowthSubTab = 'comment' | 'story_reply' | 'ice_breakers' | 'auto_messages';

const RULE_TOKENS = [
  { token: '{name}', label: 'Client Name' },
  { token: '{offer_title}', label: 'Offer Name' },
  { token: '{offer_price}', label: 'Offer Price' },
  { token: '{original_price}', label: 'Original Price' },
  { token: '{store_name}', label: 'Store Name' },
] as const;

const HQ_RULE_PRESETS = [
  {
    id: 'hq_free_store',
    labelEn: '🚀 Free Page Onboarding',
    dmTextAr:
      'أهلاً {name} 👋\nتقدر تنشئ صفحة حجز احترافية لمتجرك أو صالونك على زاهية مجاناً في دقيقتين ✨\nرابط البداية تحت 👇',
    dmTextEn:
      'Hi {name} 👋\nLaunch your booking page & QR passes on Zahya for free in 2 minutes ✨\nStart directly below 👇',
    ctaLabelAr: '🚀 أنشئ متجرك مجاناً',
    ctaLabelEn: '🚀 Create Free Page',
    publicReplyAr: 'بعتنالك رابط إنشاء متجرك المجاني في الخاص ✨',
  },
  {
    id: 'hq_pro_pitch',
    labelEn: '👑 Zahya Pro Pitch',
    dmTextAr:
      'أهلاً {name} 👑\nمع باقة {offer_title} تقدر تفعل الرد التلقائي على التعليقات والستوري وأزرار البداية وتحويل عملاء إنستغرام لحجوزات أوتوماتيك 👇',
    dmTextEn:
      'Hi {name} 👑\nWith {offer_title}, automate Reels comments, Story replies & full Instagram DM conversion 👇',
    ctaLabelAr: '👑 شوف تفاصيل Pro',
    ctaLabelEn: '👑 View Zahya Pro',
    publicReplyAr: 'بعتنالك كل تفاصيل الباقة والرابط في الخاص 💌',
  },
  {
    id: 'hq_live_demo',
    labelEn: '✨ Live Demo Tour',
    dmTextAr:
      'أهلاً {name} ✨\nشوف تجربة الحجز الكاملة على متاجر زاهية لايف، وجرب بناء صفحتك في دقيقتين 👇',
    dmTextEn:
      'Hi {name} ✨\nExplore live Zahya merchant pages and see how clients book & check in with QR 👇',
    ctaLabelAr: '✨ شاهد المتاجر',
    ctaLabelEn: '✨ See Live Demo',
    publicReplyAr: 'بعتنالك رابط التجربة المباشرة في الخاص ✨',
  },
] as const;

export function IgGrowthPanel({
  provider,
  offers,
  services,
  isPro,
  initialRuleDraft,
  onClearInitialRuleDraft,
  onOpenUpgrade,
  adminFetch,
  onSaved,
  onError,
  autoMessagesExtra,
  apiBase = '/api/admin/ig-growth',
  dmTemplatesApiBase = '/api/admin/dm-templates',
  hqMode = false,
}: {
  provider: Provider;
  offers: Service[];
  services: Service[];
  isPro: boolean;
  initialRuleDraft?: { offer: Service; triggerType: IgAutomationTriggerType; nonce: number } | null;
  onClearInitialRuleDraft?: () => void;
  onOpenUpgrade: () => void;
  adminFetch: AuthedFetcher;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  autoMessagesExtra?: ReactNode;
  apiBase?: string;
  dmTemplatesApiBase?: string;
  hqMode?: boolean;
}) {
  const cleanApiBase = apiBase.replace(/\/+$/, '');
  const effectiveIsPro = hqMode ? true : isPro;
  const [subTab, setSubTab] = useState<GrowthSubTab>(effectiveIsPro ? 'comment' : 'auto_messages');
  const [state, setState] = useState<IgGrowthStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingWebhook, setSyncingWebhook] = useState(false);

  // Rule modal state (shared between Comment-to-DM & Story Reply)
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<IgAutomationRule | null>(null);
  const [triggerType, setTriggerType] = useState<IgAutomationTriggerType>('comment');
  const [ruleName, setRuleName] = useState('');
  const [targetPostId, setTargetPostId] = useState('');
  const [targetPostLabel, setTargetPostLabel] = useState('');
  const [matchMode, setMatchMode] = useState<IgAutomationMatchMode>('contains');
  const [keywords, setKeywords] = useState('');
  const [linkedOfferId, setLinkedOfferId] = useState('');
  const [replyDmText, setReplyDmText] = useState('');
  const [publicCommentReply, setPublicCommentReply] = useState('');
  const [ctaButtonLabel, setCtaButtonLabel] = useState('');
  const [savingRule, setSavingRule] = useState(false);
  const [recentPosts, setRecentPosts] = useState<IgRecentPostSummary[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const dmTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Ice Breakers editor state
  const [iceBreakers, setIceBreakers] = useState<IgIceBreakerItem[]>([]);
  const [savingIceBreakers, setSavingIceBreakers] = useState(false);
  const [ibSyncNote, setIbSyncNote] = useState('');

  const catalogItems = useMemo(() => [...offers, ...services], [offers, services]);
  const storeIsArabic = useMemo(
    () => /[\u0600-\u06FF]/.test(`${provider.name} ${provider.tagline}`),
    [provider.name, provider.tagline],
  );
  const defaultLang: 'ar' | 'en' = storeIsArabic || hqMode ? 'ar' : 'en';

  const loadGrowthState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch(cleanApiBase, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as IgGrowthStateResponse;
        setState(data);
        setIceBreakers(data.iceBreakers ?? []);
      }
    } catch {
      // Keep quiet on transient error.
    } finally {
      setLoading(false);
    }
  }, [adminFetch, cleanApiBase]);

  useEffect(() => {
    void loadGrowthState();
  }, [loadGrowthState]);

  const openNewRuleModal = useCallback(
    (type: IgAutomationTriggerType, prefilledOffer?: Service | null) => {
      setEditingRule(null);
      setTriggerType(type);
      setRuleName(
        prefilledOffer
          ? `${prefilledOffer.title} (${type === 'story_reply' ? 'Story' : 'Post'})`
          : '',
      );
      setTargetPostId('');
      setTargetPostLabel('');
      setMatchMode(type === 'story_reply' && !prefilledOffer ? 'any' : 'contains');
      setKeywords(
        hqMode
          ? type === 'comment'
            ? 'زاهية, سعر, باقة, تفاصيل, متجر, عايز, zahya, price, demo'
            : 'زاهية, سعر, باقة, 🔥, 😍, zahya, demo'
          : type === 'comment'
            ? 'عرض, حجز, سعر, details, offer, book'
            : 'عرض, حجز, سعر, 🔥, 😍, book',
      );
      setLinkedOfferId(prefilledOffer?.id || '');
      const priceInfo = resolveRuleOfferPriceInfo(provider, prefilledOffer);
      setReplyDmText(
        hqMode && !prefilledOffer
          ? HQ_RULE_PRESETS[0].dmTextAr
          : buildDefaultIgRuleDmText({
              triggerType: type,
              lang: defaultLang,
              storeName: provider.name,
              offer: prefilledOffer,
              priceLabel: priceInfo.priceLabel,
              originalLabel: priceInfo.originalLabel,
            }),
      );
      setPublicCommentReply(
        type === 'comment'
          ? hqMode
            ? 'بعتنالك كل التفاصيل ورابط البدء في الخاص ✨'
            : defaultLang === 'ar'
              ? 'بعتنالك تفاصيل العرض ورابط الحجز في الخاص 💌'
              : 'Sent you the offer & booking link in DM! 💌'
          : '',
      );
      setCtaButtonLabel(
        hqMode
          ? '🚀 أنشئ متجرك مجاناً'
          : prefilledOffer
            ? defaultLang === 'ar'
              ? 'احجز العرض الآن'
              : 'Book Offer'
            : defaultLang === 'ar'
              ? 'احجز الآن'
              : 'Book Now',
      );
      setRuleModalOpen(true);
    },
    [defaultLang, hqMode, provider],
  );

  // If user launched straight from an Offer card ("Story Reply DM" / "Comment-to-DM")
  useEffect(() => {
    if (!initialRuleDraft || !effectiveIsPro) return;
    setSubTab(initialRuleDraft.triggerType);
    openNewRuleModal(initialRuleDraft.triggerType, initialRuleDraft.offer);
    onClearInitialRuleDraft?.();
  }, [effectiveIsPro, initialRuleDraft, onClearInitialRuleDraft, openNewRuleModal]);

  function openEditRule(rule: IgAutomationRule) {
    setEditingRule(rule);
    setTriggerType(rule.triggerType);
    setRuleName(rule.ruleName);
    setTargetPostId(rule.targetPostId);
    setTargetPostLabel(rule.targetPostLabel);
    setMatchMode(rule.matchMode);
    setKeywords(rule.keywords);
    setLinkedOfferId(rule.linkedOfferId);
    setReplyDmText(rule.replyDmText);
    setPublicCommentReply(rule.publicCommentReply);
    setCtaButtonLabel(rule.ctaButtonLabel);
    setRuleModalOpen(true);
  }

  function handleLinkedOfferChange(nextOfferId: string) {
    setLinkedOfferId(nextOfferId);
    const chosen = catalogItems.find((i) => i.id === nextOfferId) ?? null;
    if (chosen) {
      const priceInfo = resolveRuleOfferPriceInfo(provider, chosen);
      setReplyDmText(
        buildDefaultIgRuleDmText({
          triggerType,
          lang: defaultLang,
          storeName: provider.name,
          offer: chosen,
          priceLabel: priceInfo.priceLabel,
          originalLabel: priceInfo.originalLabel,
        }),
      );
      if (!ruleName.trim()) {
        setRuleName(`${chosen.title}`);
      }
      if (!ctaButtonLabel.trim()) {
        setCtaButtonLabel(defaultLang === 'ar' ? 'احجز العرض الآن' : 'Book Offer');
      }
    }
  }

  function insertRuleToken(tok: string) {
    const el = dmTextareaRef.current;
    if (!el) {
      setReplyDmText((prev) => `${prev}${prev ? ' ' : ''}${tok}`);
      return;
    }
    const start = el.selectionStart ?? replyDmText.length;
    const end = el.selectionEnd ?? replyDmText.length;
    const next = `${replyDmText.slice(0, start)}${tok}${replyDmText.slice(end)}`;
    setReplyDmText(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + tok.length;
      el.setSelectionRange(pos, pos);
    });
  }

  async function loadRecentInstagramPosts() {
    setLoadingPosts(true);
    onError('');
    try {
      const res = await adminFetch(`${cleanApiBase}/posts`, { cache: 'no-store' });
      const data = (await res.json().catch(() => ({}))) as {
        posts?: IgRecentPostSummary[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Could not load recent Instagram posts.');
      setRecentPosts(data.posts ?? []);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not fetch recent posts.');
    } finally {
      setLoadingPosts(false);
    }
  }

  async function saveRule() {
    if (savingRule) return;
    setSavingRule(true);
    onError('');
    try {
      const payload = {
        triggerType,
        ruleName,
        targetPostId: triggerType === 'comment' ? targetPostId : '',
        targetPostLabel: triggerType === 'comment' ? targetPostLabel : '',
        matchMode,
        keywords,
        linkedOfferId,
        replyDmText,
        publicCommentReply: triggerType === 'comment' ? publicCommentReply : '',
        ctaButtonLabel,
      };
      const res = await adminFetch(
        editingRule
          ? `${cleanApiBase}/rules/${encodeURIComponent(editingRule.id)}`
          : `${cleanApiBase}/rules`,
        {
          method: editingRule ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
      if (res.status === 402 || data.code === 'pro_required') {
        onOpenUpgrade();
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Could not save automation rule.');
      setRuleModalOpen(false);
      await loadGrowthState();
      await onSaved('Instagram automation rule saved!');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingRule(false);
    }
  }

  async function toggleRuleActive(rule: IgAutomationRule) {
    onError('');
    const res = await adminFetch(`${cleanApiBase}/rules/${encodeURIComponent(rule.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive: !rule.isActive }),
    });
    if (!res.ok) return;
    await loadGrowthState();
    await onSaved(rule.isActive ? 'Automation paused.' : 'Automation activated.');
  }

  async function deleteRule(rule: IgAutomationRule) {
    const res = await adminFetch(`${cleanApiBase}/rules/${encodeURIComponent(rule.id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) return;
    await loadGrowthState();
    await onSaved('Automation deleted.');
  }

  async function handleSyncWebhook() {
    if (syncingWebhook) return;
    setSyncingWebhook(true);
    onError('');
    try {
      const res = await adminFetch(`${cleanApiBase}/sync-webhook`, { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        commentEnabled?: boolean;
        statusNote?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Could not enable automatic comment replies right now.');
      await loadGrowthState();
      if (data.commentEnabled) {
        await onSaved('Automatic comment replies are now active on Zahya!');
      } else {
        onError(data.statusNote || 'Could not enable automatic comment replies on Zahya yet. Please try again.');
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not enable automatic comment replies.');
    } finally {
      setSyncingWebhook(false);
    }
  }

  function addIceBreaker() {
    if (iceBreakers.length >= MAX_IG_ICE_BREAKERS) return;
    setIceBreakers((prev) => [
      ...prev,
      {
        id: `ib_${Date.now()}_${prev.length}`,
        sortOrder: prev.length,
        question: '',
        actionType: 'open_menu',
        linkedOfferId: '',
        customReplyText: '',
        payloadKey: 'ZAHYA_IB_MENU',
        isActive: true,
      },
    ]);
  }

  function applySalonPresetIceBreakers() {
    if (hqMode) {
      const proTrack = catalogItems.find((i) => i.id === 'hq_pro_plan') ?? offers[1] ?? offers[0];
      const demoTrack = catalogItems.find((i) => i.id === 'hq_browse_directory') ?? services[0];
      setIceBreakers([
        {
          id: 'ib_hq_1',
          sortOrder: 0,
          question: '🚀 أنشئ متجرك المجاني الآن',
          actionType: 'show_catalog',
          linkedOfferId: '',
          customReplyText: '',
          payloadKey: 'ZAHYA_IB_BOOK',
          isActive: true,
        },
        proTrack
          ? {
              id: 'ib_hq_2',
              sortOrder: 1,
              question: '👑 باقة Zahya Pro والأسعار',
              actionType: 'offer',
              linkedOfferId: proTrack.id,
              customReplyText: '',
              payloadKey: `ZAHYA_IB_OFFER:${proTrack.id}`,
              isActive: true,
            }
          : {
              id: 'ib_hq_2',
              sortOrder: 1,
              question: '👑 الأسعار والباقات',
              actionType: 'open_menu',
              linkedOfferId: '',
              customReplyText: '',
              payloadKey: 'ZAHYA_IB_MENU',
              isActive: true,
            },
        {
          id: 'ib_hq_3',
          sortOrder: 2,
          question: '💬 اسأل فريق المبيعات',
          actionType: 'inquiry',
          linkedOfferId: '',
          customReplyText: '',
          payloadKey: 'ZAHYA_IB_INQUIRY',
          isActive: true,
        },
        demoTrack
          ? {
              id: 'ib_hq_4',
              sortOrder: 3,
              question: '✨ شاهد متاجر زاهية لايف',
              actionType: 'offer',
              linkedOfferId: demoTrack.id,
              customReplyText: '',
              payloadKey: `ZAHYA_IB_OFFER:${demoTrack.id}`,
              isActive: true,
            }
          : {
              id: 'ib_hq_4',
              sortOrder: 3,
              question: '📋 القائمة الرئيسية',
              actionType: 'open_menu',
              linkedOfferId: '',
              customReplyText: '',
              payloadKey: 'ZAHYA_IB_MENU',
              isActive: true,
            },
      ]);
      return;
    }

    const firstOffer = offers[0] ?? services[0];
    const items: IgIceBreakerItem[] = [
      {
        id: `ib_preset_1`,
        sortOrder: 0,
        question: defaultLang === 'ar' ? '✨ عرض الأسعار والحجز الآن' : '✨ Prices & Instant Booking',
        actionType: 'show_catalog',
        linkedOfferId: '',
        customReplyText: '',
        payloadKey: 'ZAHYA_IB_BOOK',
        isActive: true,
      },
      firstOffer
        ? {
            id: `ib_preset_2`,
            sortOrder: 1,
            question:
              defaultLang === 'ar'
                ? `🎁 احجزي عرض ${firstOffer.title}`.slice(0, MAX_ICE_BREAKER_QUESTION_LEN)
                : `🎁 Grab ${firstOffer.title} Offer`.slice(0, MAX_ICE_BREAKER_QUESTION_LEN),
            actionType: 'offer',
            linkedOfferId: firstOffer.id,
            customReplyText: '',
            payloadKey: `ZAHYA_IB_OFFER:${firstOffer.id}`,
            isActive: true,
          }
        : {
            id: `ib_preset_2`,
            sortOrder: 1,
            question: defaultLang === 'ar' ? '📋 القائمة الرئيسية' : '📋 Main Booking Menu',
            actionType: 'open_menu',
            linkedOfferId: '',
            customReplyText: '',
            payloadKey: 'ZAHYA_IB_MENU',
            isActive: true,
          },
      {
        id: `ib_preset_3`,
        sortOrder: 2,
        question: defaultLang === 'ar' ? '💬 لدي سؤال لفريق العمل' : '💬 Ask a Question',
        actionType: 'inquiry',
        linkedOfferId: '',
        customReplyText: '',
        payloadKey: 'ZAHYA_IB_INQUIRY',
        isActive: true,
      },
      {
        id: `ib_preset_4`,
        sortOrder: 3,
        question: defaultLang === 'ar' ? '📅 تعديل أو إلغاء حجز' : '📅 Cancel or Reschedule',
        actionType: 'cancel',
        linkedOfferId: '',
        customReplyText: '',
        payloadKey: 'ZAHYA_IB_CANCEL',
        isActive: true,
      },
    ];
    setIceBreakers(items);
  }

  async function saveIceBreakers() {
    if (savingIceBreakers) return;
    setSavingIceBreakers(true);
    setIbSyncNote('');
    onError('');
    try {
      const res = await adminFetch(`${cleanApiBase}/ice-breakers`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ iceBreakers }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        iceBreakers?: IgIceBreakerItem[];
        syncedToInstagram?: boolean;
        syncWarning?: string;
        code?: string;
        error?: string;
      };
      if (res.status === 402 || data.code === 'pro_required') {
        onOpenUpgrade();
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Could not save Ice Breakers.');
      setIceBreakers(data.iceBreakers ?? []);
      if (data.syncWarning) setIbSyncNote(data.syncWarning);
      await onSaved(
        data.syncedToInstagram
          ? 'Instagram Ice Breakers saved & synced live!'
          : 'Ice Breakers saved to Zahya!',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingIceBreakers(false);
    }
  }

  const commentRules = (state?.rules ?? []).filter((r) => r.triggerType === 'comment');
  const storyRules = (state?.rules ?? []).filter((r) => r.triggerType === 'story_reply');
  const displayHandle = (
    state?.igHandle ||
    provider.instagramHandle ||
    (hqMode ? 'zahya' : provider.slug)
  ).replace(/^@+/, '');
  const previewOffer = catalogItems.find((i) => i.id === linkedOfferId) ?? null;
  const liveDmPreview = renderIgRuleDmText({
    rule: { triggerType, replyDmText },
    provider,
    clientName: defaultLang === 'ar' ? 'سارة' : 'Sara',
    linkedOffer: previewOffer,
    lang: defaultLang,
  });

  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-xl font-medium">
              {hqMode ? 'Zahya HQ Growth & DM Automations' : 'Instagram DM & Growth Automations'}
            </h2>
            {effectiveIsPro ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                <Crown size={11} /> {hqMode ? 'HQ Unlimited' : 'Pro Unlocked'}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                <Lock size={10} /> Pro: {PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-5 text-stone-600">
            {hqMode
              ? 'Convert Instagram followers into Zahya store owners with automated Comment-to-DM, Story replies, Ice Breakers, and tracked Signup/Pro links.'
              : 'Manage your Auto Messages, Reels/Post comments, Story offer replies, and Ice Breaker buttons all in one place.'}
          </p>
        </div>
      </div>

      {!loading && state && !state.isConnected && subTab !== 'auto_messages' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
          Connect your Instagram account above when you&apos;re ready to go live. Rules &amp; Ice Breakers you save below will activate as soon as Instagram is connected.
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-stone-200 pb-3">
        <button
          type="button"
          onClick={() => setSubTab('comment')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
            subTab === 'comment'
              ? 'bg-ink text-white'
              : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
          }`}
        >
          <MessageCircle size={13} /> Comment-to-DM ({commentRules.length})
          {!effectiveIsPro && <Lock size={10} className="opacity-70" />}
        </button>
        <button
          type="button"
          onClick={() => setSubTab('story_reply')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
            subTab === 'story_reply'
              ? 'bg-ink text-white'
              : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
          }`}
        >
          <Instagram size={13} /> Story Reply Auto-DM ({storyRules.length})
          {!effectiveIsPro && <Lock size={10} className="opacity-70" />}
        </button>
        <button
          type="button"
          onClick={() => setSubTab('ice_breakers')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
            subTab === 'ice_breakers'
              ? 'bg-ink text-white'
              : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
          }`}
        >
          <Zap size={13} /> Ice Breakers ({iceBreakers.filter((i) => i.isActive).length}/4)
          {!effectiveIsPro && <Lock size={10} className="opacity-70" />}
        </button>
        <button
          type="button"
          onClick={() => setSubTab('auto_messages')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
            subTab === 'auto_messages'
              ? 'bg-ink text-white'
              : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
          }`}
        >
          <MessageSquareText size={13} /> Auto Messages
        </button>
      </div>

      {/* Pro lock banner for Pro-only tabs */}
      {!effectiveIsPro && subTab !== 'auto_messages' && (
        <div className="rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50 via-white to-white p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-amber-100 text-amber-900">
                <Zap size={18} />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-ink">
                    Comment-to-DM, Story Replies &amp; Ice Breakers
                  </h3>
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-950">
                    <Lock size={10} /> Pro · {PRO_PLAN_PRICE_EGP.toLocaleString('en-US')} EGP/mo
                  </span>
                </div>
                <p className="mt-1 text-xs leading-5 text-stone-600">
                  Turn every Reel, Post comment, and Instagram Story reply into instant Offer DMs with one-tap booking buttons — plus 4 tap-to-start DM Ice Breakers.
                </p>
              </div>
            </div>
            <button type="button" onClick={onOpenUpgrade} className="primary-button bg-ink text-xs">
              <Crown size={14} /> Unlock with Zahya Pro
            </button>
          </div>
        </div>
      )}

      {/* SubTab 1 & 2: Comment-to-DM & Story Reply Rules */}
      {effectiveIsPro && (subTab === 'comment' || subTab === 'story_reply') && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-ink">
                {subTab === 'comment'
                  ? 'Reply to Post & Reel Comments Automatically'
                  : hqMode
                    ? 'Send Signup & Pro Links When Business Owners Reply to Stories'
                    : 'Send Offer & Booking Links When Clients Reply to Stories'}
              </p>
              <p className="text-xs text-stone-500">
                {subTab === 'comment'
                  ? hqMode
                    ? 'When someone comments keywords like "زاهية" or "سعر", Zahya sends a Private DM with a tracked Signup/Pro link + optional public reply.'
                    : 'When someone comments keywords like "عرض" or "سعر", Zahya sends a Private DM with your Offer link + optional public reply.'
                  : hqMode
                    ? 'When someone replies to a Zahya Story, automatically send the matching Signup or Pro link with a one-tap button.'
                    : 'When a follower replies to any Story promo with keywords (or any reply), automatically send the matching Offer & instant booking button.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openNewRuleModal(subTab, offers[0] ?? null)}
              className="primary-button bg-ink text-xs"
            >
              <Plus size={14} /> Add {subTab === 'comment' ? 'Comment Rule' : 'Story Reply Rule'}
            </button>
          </div>

          {subTab === 'comment' && state?.isConnected && (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                state.webhookCommentEnabled
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                  : 'border-amber-200 bg-amber-50 text-amber-950'
              }`}
            >
              <span className="flex items-center gap-1.5 font-medium">
                {state.webhookCommentEnabled ? <CheckCircle2 size={14} /> : <Sparkles size={14} />}
                {state.webhookCommentEnabled
                  ? 'Automatic comment replies are active on Zahya ✅'
                  : state.webhookStatusNote || 'Turn on automatic comment replies so Zahya messages followers as soon as they comment.'}
              </span>
              {!state.webhookCommentEnabled && (
                <button
                  type="button"
                  onClick={() => void handleSyncWebhook()}
                  disabled={syncingWebhook}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-amber-100"
                >
                  <RefreshCw size={11} className={syncingWebhook ? 'animate-spin' : ''} />
                  {syncingWebhook ? 'Turning On…' : 'Turn On Comment Replies'}
                </button>
              )}
            </div>
          )}

          {(subTab === 'comment' ? commentRules : storyRules).length === 0 ? (
            <div className="rounded-xl border border-dashed border-stone-200 bg-stone-50/60 p-6 text-center space-y-2.5">
              <p className="text-xs text-stone-600">
                {subTab === 'comment'
                  ? hqMode
                    ? 'No Comment-to-DM rules yet. Add one now to DM tracked Zahya Signup or Pro links whenever prospects comment!'
                    : 'No Comment-to-DM rules yet. Tip: Create an Offer in the Offers tab first, or start a general rule now!'
                  : 'No Story Reply rules yet. Set one up in 10 seconds whenever you post a Story!'}
              </p>
              <button
                type="button"
                onClick={() => openNewRuleModal(subTab, offers[0] ?? null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-ink hover:bg-stone-50"
              >
                <Plus size={13} /> Create First {subTab === 'comment' ? 'Comment' : 'Story'} Rule
              </button>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {(subTab === 'comment' ? commentRules : storyRules).map((rule) => {
                const offer = catalogItems.find((i) => i.id === rule.linkedOfferId);
                return (
                  <article
                    key={rule.id}
                    className={`rounded-xl border p-4 space-y-2.5 ${
                      rule.isActive ? 'border-stone-200 bg-white' : 'border-stone-200 bg-stone-50 opacity-75'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="text-sm font-semibold text-ink">
                            {rule.ruleName ||
                              (offer
                                ? offer.title
                                : rule.triggerType === 'comment'
                                  ? 'Post Comment Rule'
                                  : 'Story Reply Rule')}
                          </h3>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              rule.isActive
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-stone-200 text-stone-700'
                            }`}
                          >
                            {rule.isActive ? 'Active' : 'Paused'}
                          </span>
                          {rule.triggerCount > 0 && (
                            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-600">
                              Sent {rule.triggerCount}×
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-stone-500">
                          {rule.triggerType === 'comment'
                            ? rule.targetPostId
                              ? `Post: ${rule.targetPostLabel || rule.targetPostId}`
                              : 'Applies to: All Posts & Reels'
                            : 'Applies to: Story Replies'}
                          {' · '}
                          {rule.matchMode === 'any'
                            ? 'Matches ANY message'
                            : `Keywords (${rule.matchMode}): ${rule.keywords}`}
                        </p>
                      </div>
                    </div>

                    {offer && (
                      <div className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-950">
                        <Gift size={11} /> Linked Offer: {offer.title}
                      </div>
                    )}

                    <p className="whitespace-pre-line rounded-lg bg-stone-50 p-2.5 text-xs leading-5 text-stone-700">
                      {rule.replyDmText || '(Uses automatic offer DM message)'}
                    </p>

                    {rule.publicCommentReply && (
                      <p className="text-[11px] text-stone-500">
                        Public reply: &ldquo;{rule.publicCommentReply}&rdquo;
                      </p>
                    )}

                    <div className="flex gap-2 border-t border-stone-100 pt-2.5">
                      <button
                        type="button"
                        onClick={() => openEditRule(rule)}
                        className="flex-1 rounded-lg border border-stone-200 py-1.5 text-xs font-medium hover:bg-stone-50"
                      >
                        <Pencil size={11} className="inline me-1" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleRuleActive(rule)}
                        className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium hover:bg-stone-50"
                      >
                        {rule.isActive ? 'Pause' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteRule(rule)}
                        className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SubTab 3: Instagram Ice Breakers */}
      {effectiveIsPro && subTab === 'ice_breakers' && (
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-ink">
                  Instagram DM Ice Breakers (Up to 4 Buttons)
                </p>
                <p className="text-xs text-stone-500">
                  Shown to prospects before they type a single word. Each tap triggers Zahya instantly.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={applySalonPresetIceBreakers}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                >
                  <Sparkles size={12} /> {hqMode ? 'Use Zahya Onboarding Buttons' : 'Use 4 Popular Buttons'}
                </button>
                {iceBreakers.length < MAX_IG_ICE_BREAKERS && (
                  <button
                    type="button"
                    onClick={addIceBreaker}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-stone-50"
                  >
                    <Plus size={12} /> Add Button
                  </button>
                )}
              </div>
            </div>

            {iceBreakers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-stone-200 bg-stone-50/70 p-6 text-center space-y-2.5">
                <p className="text-xs text-stone-600">
                  Add up to 4 starter questions people see when opening a new DM with @{displayHandle}.
                </p>
                <button
                  type="button"
                  onClick={applySalonPresetIceBreakers}
                  className="primary-button bg-ink text-xs"
                >
                  <Sparkles size={13} /> Fill Recommended 4 Buttons
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                {iceBreakers.map((item, idx) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-stone-200 bg-stone-50/50 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
                        Button #{idx + 1}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() =>
                            setIceBreakers((cur) => {
                              const copy = [...cur];
                              [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                              return copy;
                            })
                          }
                          className="rounded border border-stone-200 bg-white p-1 text-stone-600 disabled:opacity-40"
                          aria-label="Move up"
                        >
                          <ArrowUp size={12} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === iceBreakers.length - 1}
                          onClick={() =>
                            setIceBreakers((cur) => {
                              const copy = [...cur];
                              [copy[idx + 1], copy[idx]] = [copy[idx], copy[idx + 1]];
                              return copy;
                            })
                          }
                          className="rounded border border-stone-200 bg-white p-1 text-stone-600 disabled:opacity-40"
                          aria-label="Move down"
                        >
                          <ArrowDown size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setIceBreakers((cur) => cur.filter((_, i) => i !== idx))
                          }
                          className="rounded border border-rose-200 bg-white p-1 text-rose-700 hover:bg-rose-50"
                          aria-label="Remove"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label className="field-label">Button Text Shown on Instagram</label>
                        <span className="text-[10px] text-stone-500 tabular-nums">
                          {Array.from(item.question).length}/{MAX_ICE_BREAKER_QUESTION_LEN}
                        </span>
                      </div>
                      <input
                        value={item.question}
                        maxLength={MAX_ICE_BREAKER_QUESTION_LEN}
                        onChange={(e) => {
                          const val = e.target.value;
                          setIceBreakers((cur) =>
                            cur.map((row, i) => (i === idx ? { ...row, question: val } : row)),
                          );
                        }}
                        placeholder="e.g. ✨ الأسعار والحجز الآن"
                        className="field-input"
                      />
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div>
                        <label className="field-label">When Tapped, Zahya Should…</label>
                        <select
                          value={item.actionType}
                          onChange={(e) => {
                            const nextAction = e.target.value as IgIceBreakerActionType;
                            setIceBreakers((cur) =>
                              cur.map((row, i) =>
                                i === idx ? { ...row, actionType: nextAction } : row,
                              ),
                            );
                          }}
                          className="field-input"
                        >
                          <option value="open_menu">
                            {hqMode ? 'Send Zahya Welcome Menu (3 Buttons)' : 'Send 3-Button Main Menu'}
                          </option>
                          <option value="show_catalog">
                            {hqMode ? 'Send Free Page Signup CTA' : 'Send Services & Offers Carousel'}
                          </option>
                          <option value="offer">
                            {hqMode ? 'Send Tracked Zahya Link (Signup / Pro / Demo)' : 'Send Specific Offer / Service Link'}
                          </option>
                          <option value="inquiry">
                            {hqMode ? 'Route to Zahya Live Sales Chat' : 'Route to Staff Inquiry'}
                          </option>
                          <option value="cancel">
                            {hqMode ? 'Route to Support / Sales' : 'Start Cancel / Reschedule Flow'}
                          </option>
                          <option value="custom_reply">Send Custom Reply Message</option>
                        </select>
                      </div>

                      {(item.actionType === 'offer' || item.actionType === 'custom_reply') && (
                        <div>
                          <label className="field-label">
                            {item.actionType === 'offer' ? 'Target Offer / Service' : 'Optional Offer Button'}
                          </label>
                          <select
                            value={item.linkedOfferId}
                            onChange={(e) => {
                              const val = e.target.value;
                              setIceBreakers((cur) =>
                                cur.map((row, i) =>
                                  i === idx ? { ...row, linkedOfferId: val } : row,
                                ),
                              );
                            }}
                            className="field-input"
                          >
                            <option value="">None / Store Booking Page</option>
                            {offers.map((o) => (
                              <option key={o.id} value={o.id}>
                                🎁 {o.title}
                              </option>
                            ))}
                            {services.map((s) => (
                              <option key={s.id} value={s.id}>
                                ✂️ {s.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    {item.actionType === 'custom_reply' && (
                      <div>
                        <label className="field-label">Custom DM Reply</label>
                        <textarea
                          rows={2}
                          value={item.customReplyText}
                          onChange={(e) => {
                            const val = e.target.value;
                            setIceBreakers((cur) =>
                              cur.map((row, i) =>
                                i === idx ? { ...row, customReplyText: val } : row,
                              ),
                            );
                          }}
                          placeholder="Type the instant answer sent when tapped…"
                          className="field-input text-xs"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {ibSyncNote && (
              <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {ibSyncNote}
              </p>
            )}

            <button
              type="button"
              onClick={() => void saveIceBreakers()}
              disabled={savingIceBreakers}
              className="primary-button bg-ink text-xs"
            >
              <Save size={14} />
              {savingIceBreakers ? 'Saving & Pushing to Instagram…' : 'Save & Push Live to Instagram'}
            </button>
          </div>

          {/* Right Live New-DM Ice Breakers Preview */}
          <div className="lg:col-span-5">
            <div className="rounded-2xl border border-stone-200 bg-stone-900 p-4 text-white space-y-4">
              <div className="flex items-center justify-between border-b border-stone-800 pb-2.5">
                <div className="flex items-center gap-2">
                  <Instagram size={15} />
                  <span className="text-xs font-semibold">@{displayHandle}</span>
                </div>
                <span className="text-[10px] text-stone-400">New Chat Preview</span>
              </div>

              <div className="py-6 text-center space-y-1">
                <p className="text-sm font-semibold">{provider.name}</p>
                <p className="text-[11px] text-stone-400">
                  {hqMode
                    ? 'Business owners see these tappable buttons when opening your DM'
                    : 'Customers see these tappable buttons when opening your DM'}
                </p>
              </div>

              <div className="space-y-2">
                {iceBreakers.filter((i) => i.isActive && i.question.trim()).length === 0 ? (
                  <p className="rounded-xl border border-stone-800 p-3 text-center text-xs text-stone-400">
                    Add at least 1 button on the left
                  </p>
                ) : (
                  iceBreakers
                    .filter((i) => i.isActive && i.question.trim())
                    .map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-stone-700 bg-stone-800 px-3.5 py-2.5 text-center text-xs font-medium text-white"
                      >
                        {item.question}
                      </div>
                    ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SubTab 4: DM Auto-Reply Messages */}
      {subTab === 'auto_messages' && (
        <div className="space-y-6">
          <DmMessageEditorCard
            embedded
            apiBase={dmTemplatesApiBase}
            hqMode={hqMode}
            adminFetch={adminFetch}
            onSaved={onSaved}
            onError={onError}
          />
          {autoMessagesExtra}
        </div>
      )}

      {/* Modal: Create / Edit Comment-to-DM or Story Reply Rule */}
      {ruleModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setRuleModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="grid max-h-[92vh] w-full max-w-4xl gap-5 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 shadow-2xl lg:grid-cols-12 sm:p-6"
          >
            <div className="flex items-center justify-between gap-3 border-b border-stone-100 pb-3 lg:col-span-12">
              <div className="flex items-center gap-2">
                <Instagram size={18} />
                <h3 className="font-display text-2xl font-medium">
                  {editingRule
                    ? 'Edit Automation Rule'
                    : triggerType === 'comment'
                      ? 'New Comment-to-DM Rule'
                      : 'New Story Reply Auto-DM Rule'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRuleModalOpen(false)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              >
                <X size={16} />
              </button>
            </div>

            {/* Left Form */}
            <div className="space-y-4 lg:col-span-7">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">
                    {hqMode ? '1. Choose Onboarding Track' : '1. Link an Offer or Service'}
                  </label>
                  <select
                    value={linkedOfferId}
                    onChange={(e) => handleLinkedOfferChange(e.target.value)}
                    className="field-input"
                  >
                    <option value="">
                      {hqMode ? 'Default Free Store Signup Link' : 'General Store Booking Link'}
                    </option>
                    {offers.length > 0 && (
                      <optgroup label={hqMode ? '🚀 Onboarding & Pro Plans' : '🎁 Offers & Packages'}>
                        {offers.map((o) => (
                          <option key={o.id} value={o.id}>
                            {hqMode ? o.title : `🎁 ${o.title}`}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {services.length > 0 && (
                      <optgroup label={hqMode ? '✨ Live Demo' : '✂️ Services'}>
                        {services.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>

                <div>
                  <label className="field-label">Rule Label (internal)</label>
                  <input
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="e.g. Weekend Story Promo"
                    className="field-input"
                  />
                </div>
              </div>

              {triggerType === 'comment' && (
                <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="field-label mb-0">2. Which Post or Reel?</label>
                    <button
                      type="button"
                      onClick={() => void loadRecentInstagramPosts()}
                      disabled={loadingPosts || !state?.isConnected}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-ink hover:bg-stone-50 disabled:opacity-50"
                    >
                      <RefreshCw size={11} className={loadingPosts ? 'animate-spin' : ''} />
                      {loadingPosts ? 'Loading…' : 'Load Recent IG Posts'}
                    </button>
                  </div>
                  <select
                    value={targetPostId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setTargetPostId(id);
                      const picked = recentPosts.find((p) => (p.platformPostId || p.id) === id);
                      setTargetPostLabel(picked?.caption || '');
                    }}
                    className="field-input text-xs"
                  >
                    <option value="">All Posts &amp; Reels (Recommended — works immediately)</option>
                    {recentPosts.map((p) => {
                      const val = p.platformPostId || p.id;
                      return (
                        <option key={val} value={val}>
                          {p.caption ? p.caption.slice(0, 60) : val} ({p.commentCount} comments)
                        </option>
                      );
                    })}
                    {targetPostId && !recentPosts.some((p) => (p.platformPostId || p.id) === targetPostId) && (
                      <option value={targetPostId}>{targetPostLabel || targetPostId}</option>
                    )}
                  </select>
                </div>
              )}

              <div className="space-y-2 rounded-xl border border-stone-200 bg-stone-50/60 p-3">
                <label className="field-label mb-0">
                  {triggerType === 'comment' ? '3. Trigger Keywords' : '2. Story Reply Trigger'}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['contains', 'Contains keyword'],
                      ['exact', 'Exact word'],
                      ['any', triggerType === 'comment' ? 'Any comment' : 'Any Story reply'],
                    ] as const
                  ).map(([modeVal, label]) => (
                    <button
                      key={modeVal}
                      type="button"
                      onClick={() => setMatchMode(modeVal)}
                      className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                        matchMode === modeVal
                          ? 'border-ink bg-ink text-white'
                          : 'border-stone-200 bg-white text-stone-700'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {matchMode !== 'any' && (
                  <input
                    value={keywords}
                    onChange={(e) => setKeywords(e.target.value)}
                    placeholder="Comma-separated: عرض, حجز, سعر, offer, book"
                    className="field-input text-xs"
                  />
                )}
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="field-label mb-0">Quick DM Presets</label>
                  <div className="flex flex-wrap gap-1">
                    {(hqMode ? HQ_RULE_PRESETS : IG_RULE_PRESETS).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setReplyDmText(defaultLang === 'ar' ? preset.dmTextAr : preset.dmTextEn);
                          setCtaButtonLabel(defaultLang === 'ar' ? preset.ctaLabelAr : preset.ctaLabelEn);
                          if (triggerType === 'comment' && preset.publicReplyAr) {
                            setPublicCommentReply(preset.publicReplyAr);
                          }
                        }}
                        className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-ink hover:bg-stone-100"
                      >
                        {preset.labelEn}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="field-label mb-0">DM Reply Message</label>
                  <span className="text-[10px] text-stone-500 tabular-nums">
                    {Array.from(replyDmText).length}/{MAX_IG_RULE_DM_LEN}
                  </span>
                </div>
                <textarea
                  ref={dmTextareaRef}
                  rows={4}
                  value={replyDmText}
                  onChange={(e) => setReplyDmText(e.target.value)}
                  className="field-input text-xs leading-5"
                />
                <div className="flex flex-wrap gap-1.5">
                  {RULE_TOKENS.map((t) => (
                    <button
                      key={t.token}
                      type="button"
                      onClick={() => insertRuleToken(t.token)}
                      className="rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-50"
                    >
                      + {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label">
                    {hqMode ? 'DM Action Button (max 20 chars)' : 'DM Booking Button (max 20 chars)'}
                  </label>
                  <input
                    value={ctaButtonLabel}
                    maxLength={20}
                    onChange={(e) => setCtaButtonLabel(e.target.value)}
                    placeholder={hqMode ? '🚀 أنشئ متجرك مجاناً' : 'احجز العرض الآن'}
                    className="field-input text-xs"
                  />
                </div>
                {triggerType === 'comment' && (
                  <div>
                    <label className="field-label">Public Comment Reply (optional)</label>
                    <input
                      value={publicCommentReply}
                      onChange={(e) => setPublicCommentReply(e.target.value)}
                      placeholder="بعتنالك التفاصيل في الخاص 💌"
                      className="field-input text-xs"
                    />
                  </div>
                )}
              </div>

              <div className="flex gap-2 border-t border-stone-100 pt-3">
                <button
                  type="button"
                  onClick={() => void saveRule()}
                  disabled={savingRule}
                  className="primary-button bg-ink text-xs"
                >
                  <Save size={14} /> {savingRule ? 'Saving…' : 'Save Automation'}
                </button>
                <button
                  type="button"
                  onClick={() => setRuleModalOpen(false)}
                  className="rounded-xl border border-stone-200 px-4 text-xs font-medium hover:bg-stone-50"
                >
                  Cancel
                </button>
              </div>
            </div>

            {/* Right Live Phone DM Preview */}
            <div className="lg:col-span-5">
              <div className="sticky top-0 rounded-2xl border border-stone-200 bg-stone-950 p-4 text-white space-y-4">
                <div className="flex items-center justify-between border-b border-stone-800 pb-2 text-xs">
                  <span className="font-semibold">@{displayHandle}</span>
                  <span className="text-[10px] text-stone-400">Live Instagram Preview</span>
                </div>

                {triggerType === 'comment' ? (
                  <div className="space-y-1.5 rounded-xl bg-stone-900 p-3 text-xs">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                      Post Comment
                    </p>
                    <p className="text-stone-200">
                      <b>client_ig:</b> {keywords.split(',')[0]?.trim() || 'عرض'}
                    </p>
                    {publicCommentReply.trim() && (
                      <p className="border-t border-stone-800 pt-1.5 text-[11px] text-emerald-300">
                        <b>@{displayHandle}:</b> {publicCommentReply}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl bg-stone-900 p-3 text-xs">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                      Story Reply
                    </p>
                    <p className="mt-1 text-stone-200">
                      Replied to your story: &ldquo;{keywords.split(',')[0]?.trim() || '🔥'}&rdquo;
                    </p>
                  </div>
                )}

                <div className="space-y-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-400">
                    Instant DM Received
                  </p>
                  <div className="overflow-hidden rounded-2xl bg-stone-800">
                    <p className="whitespace-pre-line p-3.5 text-xs leading-5 text-stone-100">
                      {liveDmPreview}
                    </p>
                    <div className="border-t border-stone-700 px-3.5 py-2.5 text-center text-xs font-semibold text-sky-300">
                      {ctaButtonLabel.trim() || (previewOffer ? 'احجز العرض الآن' : 'احجز الآن')}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
