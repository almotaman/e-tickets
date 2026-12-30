import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  CornerDownLeft,
  ExternalLink,
  Lock,
  MousePointerClick,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Smartphone,
  Trash2,
  Unlock,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FloatingSelectionToolbar } from './MotionPrimitives.tsx';
import { ChannelBrandIcon } from './PlatformIcons.tsx';
import {
  detectHardcodedSampleOverrides,
  DM_BUTTON_TEMPLATE_KEYS,
  getDmTokenLabel,
  LEGACY_DM_MESSAGE_KEYS,
  OPTION_B_MESSAGE_KEYS,
  parseDmTemplateToBlocks,
  rebindSampleOverrideToToken,
  renderDmTemplateDetailed,
  sanitizePreviewSegmentText,
  serializeDmPreviewBlocks,
  validateAndSanitizeDmTemplate,
  WHATSAPP_FLOW_MESSAGE_KEYS,
  type DmPreviewLine,
  type DmPreviewSegment,
} from '../../shared/dmTemplates.ts';
import type {
  DmMenuMode,
  DmTemplateKey,
  DmTemplateLang,
  DmTemplatesApiResponse,
  DmTemplateToken,
} from '../../shared/types.ts';

type AuthedFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const QUICK_EMOJIS = ['✨', '💖', '📅', '⏰', '💳', '📍', '✅', '🎉', '🌸', '🙏'] as const;

const STEP_BUTTON_MAP: Partial<Record<DmTemplateKey, readonly DmTemplateKey[]>> = {
  welcome_menu: ['btn_book', 'btn_inquiry', 'btn_cancel'],
  booking_link_dm: ['btn_book'],
  qr_confirm_dm: ['btn_open_qr'],
};

function normalizeButtonDraft(raw: string): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type CursorFocusTarget =
  | { kind: 'textarea' }
  | { kind: 'preview'; lineIdx: number; segIdx: number; pos: number };

export function DmMessageEditorCard({
  adminFetch,
  onSaved,
  onError,
  embedded = false,
  apiBase = '/api/admin/dm-templates',
  hqMode = false,
  channel = 'instagram',
}: {
  adminFetch: AuthedFetcher;
  onSaved: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  embedded?: boolean;
  apiBase?: string;
  hqMode?: boolean;
  channel?: 'instagram' | 'whatsapp';
}) {
  const cleanApiBase = apiBase.replace(/\/+$/, '');
  const [data, setData] = useState<DmTemplatesApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedKey, setSelectedKey] = useState<DmTemplateKey>('welcome_menu');
  const [showLegacySteps, setShowLegacySteps] = useState(false);
  const [editLang, setEditLang] = useState<DmTemplateLang>('ar');
  const [draftText, setDraftText] = useState('');
  const [buttonDrafts, setButtonDrafts] = useState<Partial<Record<DmTemplateKey, string>>>({});
  const [saving, setSaving] = useState(false);
  const [savingMode, setSavingMode] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [manualOverrideAck, setManualOverrideAck] = useState(false);
  const [unlinkedOverrideHint, setUnlinkedOverrideHint] = useState<{
    token: DmTemplateToken;
    sample: string;
  } | null>(null);
  const [localError, setLocalError] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastCursorRef = useRef<CursorFocusTarget>({ kind: 'textarea' });

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminFetch(cleanApiBase, { cache: 'no-store' });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Could not load DM message templates.');
      }
      const payload = (await res.json()) as DmTemplatesApiResponse;
      setData(payload);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to load DM templates.');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, cleanApiBase]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const activeSpec = useMemo(
    () => data?.templates.find((t) => t.key === selectedKey) ?? null,
    [data, selectedKey],
  );

  const activeOverride = activeSpec ? activeSpec.overrides[editLang] : null;
  const savedOrDefaultText = activeSpec
    ? activeOverride?.bodyText ?? activeSpec.defaults[editLang]
    : '';

  const associatedButtonKeys = useMemo(
    () => (hqMode ? [] : STEP_BUTTON_MAP[selectedKey] ?? []),
    [hqMode, selectedKey],
  );

  const associatedButtonSpecs = useMemo(() => {
    if (!data) return [];
    return associatedButtonKeys
      .map((btnKey) => data.templates.find((t) => t.key === btnKey))
      .filter((t): t is NonNullable<typeof t> => Boolean(t));
  }, [data, associatedButtonKeys]);

  const savedButtonMap = useMemo(() => {
    const map: Partial<Record<DmTemplateKey, string>> = {};
    for (const spec of associatedButtonSpecs) {
      map[spec.key] = spec.overrides[editLang]?.bodyText ?? spec.defaults[editLang];
    }
    return map;
  }, [associatedButtonSpecs, editLang]);

  useEffect(() => {
    setDraftText(savedOrDefaultText);
    setButtonDrafts(savedButtonMap);
    setLocalError('');
    setManualOverrideAck(false);
    setUnlinkedOverrideHint(null);
    lastCursorRef.current = { kind: 'textarea' };
  }, [savedOrDefaultText, savedButtonMap, selectedKey, editLang]);

  const associatedButtonsState = useMemo(() => {
    return associatedButtonSpecs.map((spec) => {
      const savedText = spec.overrides[editLang]?.bodyText ?? spec.defaults[editLang];
      const defaultText = spec.defaults[editLang];
      const draft = buttonDrafts[spec.key] ?? savedText;
      const normalizedDraft = normalizeButtonDraft(draft);
      const validation = validateAndSanitizeDmTemplate({
        templateKey: spec.key,
        lang: editLang,
        bodyText: draft,
      });
      return {
        spec,
        savedText,
        defaultText,
        hasOverride: Boolean(spec.overrides[editLang]),
        draft,
        normalizedDraft,
        charCount: Array.from(normalizedDraft).length,
        isDirty: normalizedDraft !== savedText.trim(),
        validation,
      };
    });
  }, [associatedButtonSpecs, buttonDrafts, editLang]);

  const hasAssociatedButtonOverride = useMemo(
    () => associatedButtonsState.some((b) => b.hasOverride),
    [associatedButtonsState],
  );
  const isAnyButtonDirty = useMemo(
    () => associatedButtonsState.some((b) => b.isDirty),
    [associatedButtonsState],
  );
  const firstInvalidButton = useMemo(
    () => associatedButtonsState.find((b) => !b.validation.ok) ?? null,
    [associatedButtonsState],
  );

  const hasAnyOverride = useMemo(
    () => Boolean(data?.templates.some((t) => Boolean(t.overrides.en || t.overrides.ar))),
    [data],
  );

  const isMainDirty = draftText.trim() !== savedOrDefaultText.trim();
  const isDirty = isMainDirty || isAnyButtonDirty;
  const clientValidation = useMemo(() => {
    if (!activeSpec) return null;
    const activeServiceCount =
      activeSpec.key === 'greeting'
        ? (data?.previewContext.activeServices?.length ?? activeSpec.activeServiceCount ?? 0)
        : 0;
    return validateAndSanitizeDmTemplate({
      templateKey: activeSpec.key,
      lang: editLang,
      bodyText: draftText,
      activeServiceCount,
    });
  }, [activeSpec, editLang, draftText, data]);

  const missingCriticalTokens = useMemo(() => {
    if (!activeSpec) return [] as DmTemplateToken[];
    return activeSpec.criticalTokens.filter((tok) => !draftText.includes(`{${tok}}`));
  }, [activeSpec, draftText]);

  const previewValues = useMemo(() => {
    if (!data) return {};
    const ctx = data.previewContext;
    const dynamicValues: Record<string, string> = {};
    for (const svc of ctx.activeServices ?? []) {
      dynamicValues[`service_${svc.index}`] = svc.title;
      dynamicValues[`service_${svc.index}_price`] =
        editLang === 'ar' ? svc.priceLabelAr : svc.priceLabelEn;
    }
    return {
      client_name: ctx.clientName,
      store_name: ctx.storeName,
      services_list: editLang === 'ar' ? ctx.servicesListAr : ctx.servicesListEn,
      dates_list: editLang === 'ar' ? ctx.datesListAr : ctx.datesListEn,
      slots_list: ctx.slotsList,
      service_name: ctx.serviceName,
      date: ctx.date,
      time: ctx.time,
      total: ctx.total,
      deposit_amount: editLang === 'ar' ? ctx.depositAmountAr : ctx.depositAmountEn,
      payment_handles: editLang === 'ar' ? ctx.paymentHandlesAr : ctx.paymentHandlesEn,
      check_in_url: ctx.checkInUrl,
      dynamicValues,
    };
  }, [data, editLang]);

  const detailedPreview = useMemo(() => {
    if (!data || !activeSpec) {
      return { body: '', appendedFallbackLines: [] as string[], combined: '', usedTokens: [] as DmTemplateToken[] };
    }
    const ctx = data.previewContext;
    return renderDmTemplateDetailed({
      key: activeSpec.key,
      lang: editLang,
      customBody: draftText,
      values: previewValues,
      enforceDepositFact: ctx.depositRequired,
      hasPaymentHandles: Boolean(ctx.paymentHandlesEn || ctx.paymentHandlesAr),
    });
  }, [data, activeSpec, editLang, draftText, previewValues]);

  const parsedLines = useMemo(() => {
    if (!activeSpec) return [] as DmPreviewLine[];
    return parseDmTemplateToBlocks(
      draftText,
      activeSpec.allowedTokens.map((c) => c.token),
    );
  }, [activeSpec, draftText]);

  const overrideWarnings = useMemo(() => {
    if (!activeSpec) return [];
    return detectHardcodedSampleOverrides({
      key: activeSpec.key,
      draftText,
      values: previewValues,
    });
  }, [activeSpec, draftText, previewValues]);

  useEffect(() => {
    if (overrideWarnings.length === 0) {
      setManualOverrideAck(false);
    }
  }, [overrideWarnings.length]);

  function applyPreviewLines(nextLines: DmPreviewLine[]) {
    const serialized = serializeDmPreviewBlocks(nextLines);
    setDraftText(serialized);
    setLocalError('');
  }

  function updatePreviewSegmentText(lineIdx: number, segIdx: number, rawNext: string) {
    // Convert Enter keypress inside inline preview input into a line break
    if (rawNext.includes('\n')) {
      const splitParts = rawNext.split(/\r?\n/);
      const cloned = parsedLines.map((l) => ({ ...l, segments: l.segments.map((s) => ({ ...s })) }));
      const line = cloned[lineIdx];
      if (!line) return;
      const beforeSegs = line.segments.slice(0, segIdx);
      const afterSegs = line.segments.slice(segIdx + 1);
      const firstLineSegs: DmPreviewSegment[] = [
        ...beforeSegs,
        { kind: 'text', value: sanitizePreviewSegmentText(splitParts[0] ?? '') },
      ];
      const newRows: DmPreviewLine[] = [{ index: lineIdx, segments: firstLineSegs }];
      for (let i = 1; i < splitParts.length; i++) {
        const piece = sanitizePreviewSegmentText(splitParts[i] ?? '');
        const segs: DmPreviewSegment[] =
          i === splitParts.length - 1 ? [{ kind: 'text', value: piece }, ...afterSegs] : [{ kind: 'text', value: piece }];
        newRows.push({ index: lineIdx + i, segments: segs });
      }
      cloned.splice(lineIdx, 1, ...newRows);
      applyPreviewLines(cloned);
      return;
    }

    const sanitizedVal = sanitizePreviewSegmentText(rawNext);
    const nextLines = parsedLines.map((l, idx) => {
      if (idx !== lineIdx) return l;
      return {
        ...l,
        segments: l.segments.map((s, sIdx) =>
          sIdx === segIdx && s.kind === 'text' ? { ...s, value: sanitizedVal } : s,
        ),
      };
    });
    applyPreviewLines(nextLines);
  }

  function insertTokenIntoPreviewLine(lineIdx: number, segIdx: number, pos: number, token: DmTemplateToken) {
    const cloned = parsedLines.map((l) => ({ ...l, segments: l.segments.map((s) => ({ ...s })) }));
    const line = cloned[lineIdx];
    if (!line) return false;
    const seg = line.segments[segIdx];
    if (!seg || seg.kind !== 'text') return false;
    const safePos = Math.max(0, Math.min(pos, seg.value.length));
    const leftText = seg.value.slice(0, safePos);
    const rightText = seg.value.slice(safePos);
    const replacement: DmPreviewSegment[] = [
      { kind: 'text', value: leftText },
      { kind: 'token', token },
      { kind: 'text', value: rightText },
    ];
    line.segments.splice(segIdx, 1, ...replacement);
    applyPreviewLines(cloned);
    return true;
  }

  function insertSnippetAtCursor(snippet: string) {
    const cursor = lastCursorRef.current;
    if (cursor.kind === 'preview' && parsedLines[cursor.lineIdx]) {
      if (snippet === '\n' || snippet === '\n\n') {
        const line = parsedLines[cursor.lineIdx];
        const seg = line?.segments[cursor.segIdx];
        const cloned = parsedLines.map((l) => ({ ...l, segments: l.segments.map((s) => ({ ...s })) }));
        const extraBlank: DmPreviewLine[] =
          snippet === '\n\n' ? [{ index: cursor.lineIdx + 1, segments: [{ kind: 'text', value: '' }] }] : [];
        if (seg && seg.kind === 'text') {
          const safePos = Math.max(0, Math.min(cursor.pos, seg.value.length));
          const leftVal = seg.value.slice(0, safePos);
          const rightVal = seg.value.slice(safePos);
          const headLine: DmPreviewLine = {
            index: cursor.lineIdx,
            segments: [...line.segments.slice(0, cursor.segIdx), { kind: 'text', value: leftVal }],
          };
          const tailLine: DmPreviewLine = {
            index: cursor.lineIdx + 1 + extraBlank.length,
            segments: [{ kind: 'text', value: rightVal }, ...line.segments.slice(cursor.segIdx + 1)],
          };
          cloned.splice(cursor.lineIdx, 1, headLine, ...extraBlank, tailLine);
        } else {
          cloned.splice(cursor.lineIdx + 1, 0, ...extraBlank, {
            index: cursor.lineIdx + 2,
            segments: [{ kind: 'text', value: '' }],
          });
        }
        applyPreviewLines(cloned);
        return;
      }

      const tokenOnly = /^\{([a-z0-9_]+)\}$/i.exec(snippet);
      if (tokenOnly && activeSpec?.allowedTokens.some((c) => c.token === tokenOnly[1])) {
        const ok = insertTokenIntoPreviewLine(
          cursor.lineIdx,
          cursor.segIdx,
          cursor.pos,
          tokenOnly[1] as DmTemplateToken,
        );
        if (ok) return;
      } else {
        const line = parsedLines[cursor.lineIdx];
        const seg = line?.segments[cursor.segIdx];
        if (seg && seg.kind === 'text') {
          const safePos = Math.max(0, Math.min(cursor.pos, seg.value.length));
          const nextVal = `${seg.value.slice(0, safePos)}${snippet}${seg.value.slice(safePos)}`;
          lastCursorRef.current = { ...cursor, pos: safePos + snippet.length };
          updatePreviewSegmentText(cursor.lineIdx, cursor.segIdx, nextVal);
          return;
        }
      }
    }

    const el = textareaRef.current;
    if (!el) {
      setDraftText((prev) => `${prev}${snippet}`);
      setLocalError('');
      return;
    }
    const start = el.selectionStart ?? draftText.length;
    const end = el.selectionEnd ?? draftText.length;
    const nextValue = `${draftText.slice(0, start)}${snippet}${draftText.slice(end)}`;
    setDraftText(nextValue);
    setLocalError('');
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + snippet.length;
      el.setSelectionRange(caret, caret);
    });
  }

  function insertTokenAtCursor(token: DmTemplateToken) {
    insertSnippetAtCursor(`{${token}}`);
  }

  function movePreviewLine(lineIdx: number, delta: -1 | 1) {
    const target = lineIdx + delta;
    if (target < 0 || target >= parsedLines.length) return;
    const nextLines = [...parsedLines];
    const [moved] = nextLines.splice(lineIdx, 1);
    nextLines.splice(target, 0, moved);
    applyPreviewLines(nextLines);
  }

  function addBlankLineAfter(lineIdx: number) {
    const nextLines = [...parsedLines];
    nextLines.splice(lineIdx + 1, 0, { index: lineIdx + 1, segments: [{ kind: 'text', value: '' }] });
    applyPreviewLines(nextLines);
  }

  function removePreviewLine(lineIdx: number) {
    if (parsedLines.length <= 1) return;
    const nextLines = parsedLines.filter((_, idx) => idx !== lineIdx);
    applyPreviewLines(nextLines);
  }

  function moveChipWithinLine(lineIdx: number, segIdx: number, delta: -1 | 1) {
    const nextLines = parsedLines.map((l) => ({ ...l, segments: l.segments.map((s) => ({ ...s })) }));
    const line = nextLines[lineIdx];
    if (!line) return;
    const targetIdx = segIdx + delta;
    if (targetIdx < 0 || targetIdx >= line.segments.length) return;
    const [chip] = line.segments.splice(segIdx, 1);
    line.segments.splice(targetIdx, 0, chip);
    applyPreviewLines(nextLines);
  }

  function handleAttemptUnlockChip(lineIdx: number, segIdx: number, token: DmTemplateToken) {
    const dynMap = previewValues.dynamicValues as Record<string, string> | undefined;
    const rawFromMap =
      dynMap && token in dynMap
        ? dynMap[token]
        : previewValues[token as keyof typeof previewValues];
    const liveVal = String(typeof rawFromMap === 'string' ? rawFromMap : '').trim();
    const fallbackText = liveVal && !liveVal.includes('\n') ? liveVal : token;
    const nextLines = parsedLines.map((l, idx) => {
      if (idx !== lineIdx) return l;
      return {
        ...l,
        segments: l.segments.map((s, sIdx) =>
          sIdx === segIdx ? { kind: 'text' as const, value: fallbackText } : s,
        ),
      };
    });
    setUnlinkedOverrideHint({ token, sample: fallbackText });
    setManualOverrideAck(false);
    applyPreviewLines(nextLines);
  }

  function handleRebindOverride(token: DmTemplateToken, matchedSample: string) {
    setDraftText((cur) => rebindSampleOverrideToToken(cur, token, matchedSample));
    setUnlinkedOverrideHint(null);
    setManualOverrideAck(false);
    setLocalError('');
  }

  function handleResetPreview() {
    setDraftText(savedOrDefaultText);
    setButtonDrafts(savedButtonMap);
    setLocalError('');
    setManualOverrideAck(false);
    setUnlinkedOverrideHint(null);
  }

  async function handleSave() {
    if (!activeSpec || saving) return;
    if (isMainDirty && clientValidation && !clientValidation.ok) {
      setLocalError(clientValidation.error);
      return;
    }
    if (firstInvalidButton && !firstInvalidButton.validation.ok) {
      setLocalError(firstInvalidButton.validation.error);
      return;
    }
    if (isMainDirty && overrideWarnings.length > 0 && !manualOverrideAck) {
      setLocalError(
        editLang === 'ar'
          ? 'يوجد نص ثابت بدلاً من متغير ديناميكي — أعد ربطه بالمتغير أو وافق على التعديل اليدوي أولاً.'
          : 'Hardcoded sample value detected — re-bind it to its live token or confirm the manual override warning first.',
      );
      return;
    }
    const pendingSaves: Array<{ templateKey: DmTemplateKey; bodyText: string }> = [];
    if (isMainDirty) {
      pendingSaves.push({ templateKey: activeSpec.key, bodyText: draftText });
    }
    for (const btn of associatedButtonsState) {
      if (btn.isDirty) {
        pendingSaves.push({ templateKey: btn.spec.key, bodyText: btn.draft });
      }
    }
    if (pendingSaves.length === 0) return;

    setSaving(true);
    setLocalError('');
    onError('');
    try {
      for (const item of pendingSaves) {
        const res = await adminFetch(cleanApiBase, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            templateKey: item.templateKey,
            lang: editLang,
            bodyText: item.bodyText,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string; bodyText?: string };
        if (!res.ok) throw new Error(json.error || 'Could not save DM template.');
      }
      setUnlinkedOverrideHint(null);
      setManualOverrideAck(false);
      await loadTemplates();
      await onSaved(
        editLang === 'ar' ? 'تم حفظ رسالة إنستغرام بنجاح!' : 'Instagram DM message saved!',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Save failed.';
      setLocalError(msg);
      onError(msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleMenuModeChange(nextMode: DmMenuMode) {
    if (!data || savingMode || (data.dmMenuMode ?? 'chunked') === nextMode) return;
    setSavingMode(true);
    setLocalError('');
    onError('');
    try {
      const res = await adminFetch('/api/admin/provider', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dmMenuMode: nextMode }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error || 'Could not update DM menu display mode.');
      setData((cur) => (cur ? { ...cur, dmMenuMode: nextMode } : cur));
      await onSaved(
        editLang === 'ar'
          ? 'تم تحديث طريقة عرض قائمة الخدمات في إنستغرام!'
          : 'Instagram service menu mode updated!',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Update failed.';
      setLocalError(msg);
      onError(msg);
    } finally {
      setSavingMode(false);
    }
  }

  async function handleReset(all: boolean) {
    if (!activeSpec || resetting) return;
    setResetting(true);
    setLocalError('');
    onError('');
    try {
      if (all) {
        const res = await adminFetch(`${cleanApiBase}/reset`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(json.error || 'Could not reset template.');
      } else {
        const keysToReset: DmTemplateKey[] = [];
        if (activeOverride) keysToReset.push(activeSpec.key);
        for (const btn of associatedButtonsState) {
          if (btn.hasOverride) keysToReset.push(btn.spec.key);
        }
        if (keysToReset.length === 0) keysToReset.push(activeSpec.key);
        for (const key of keysToReset) {
          const res = await adminFetch(`${cleanApiBase}/reset`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ templateKey: key, lang: editLang }),
          });
          const json = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok) throw new Error(json.error || 'Could not reset template.');
        }
      }
      setConfirmResetAll(false);
      setUnlinkedOverrideHint(null);
      setManualOverrideAck(false);
      await loadTemplates();
      await onSaved(
        all
          ? editLang === 'ar'
            ? 'تمت استعادة جميع الرسائل الافتراضية.'
            : 'All DM messages reset to defaults.'
          : editLang === 'ar'
            ? 'تمت استعادة هذه الرسالة للوضع الافتراضي.'
            : 'Message reset to default.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Reset failed.';
      setLocalError(msg);
      onError(msg);
    } finally {
      setResetting(false);
    }
  }

  const WrapperTag = embedded ? 'div' : 'section';
  const wrapperClass = embedded
    ? 'space-y-5'
    : 'rounded-2xl border border-stone-200 bg-white p-6 space-y-5';

  return (
    <WrapperTag className={wrapperClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {!embedded && (
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-stone-200 bg-stone-50 text-ink">
              <ChannelBrandIcon platform={channel} size={22} />
            </span>
          )}
          <div>
            {embedded ? (
              <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
                <ChannelBrandIcon platform={channel} size={18} />
                {channel === 'whatsapp'
                  ? editLang === 'ar'
                    ? 'تخصيص رسائل الرد التلقائي على واتساب'
                    : 'WhatsApp Auto-Reply Messages'
                  : editLang === 'ar'
                    ? 'تخصيص رسائل الرد التلقائي على إنستغرام'
                    : 'Instagram DM Auto-Reply Messages'}
              </h3>
            ) : (
              <h2 className="font-display text-xl font-medium">
                {channel === 'whatsapp'
                  ? editLang === 'ar'
                    ? 'تخصيص رسائل الرد التلقائي على واتساب'
                    : 'WhatsApp Auto-Reply Messages'
                  : editLang === 'ar'
                    ? 'تخصيص رسائل الرد التلقائي على إنستغرام'
                    : 'Instagram DM Auto-Reply Messages'}
              </h2>
            )}
            <p className="mt-1 text-xs leading-5 text-stone-600">
              {editLang === 'ar'
                ? 'عدّل نصوص الرد التلقائي من المحرر أو مباشرة داخل معاينة الموبايل — الحقول المقفولة (🔒) تتغير تلقائياً لكل حجز.'
                : 'Edit directly on the left or inside the mobile DM card on the right — locked chips (🔒) update automatically for each booking.'}
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-1">
          <button
            type="button"
            onClick={() => setEditLang('ar')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              editLang === 'ar' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
            }`}
          >
            العربية
          </button>
          <button
            type="button"
            onClick={() => setEditLang('en')}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              editLang === 'en' ? 'bg-ink text-white shadow-sm' : 'text-stone-600 hover:text-ink'
            }`}
          >
            English
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="h-44 animate-pulse rounded-xl bg-stone-100" />
      ) : data && activeSpec ? (
        <div className="space-y-4">
          {/* Per-store menu delivery mode toggle (only relevant for legacy Instagram text menu) */}
          {!hqMode && channel !== 'whatsapp' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5">
              <div>
                <p className="text-xs font-semibold text-ink">
                  {editLang === 'ar' ? 'عرض الخدمات الطويلة (أكثر من 8 خدمات)' : 'Long Service Catalog Delivery'}
                </p>
                <p className="text-[11px] text-stone-600">
                  {editLang === 'ar'
                    ? 'إرسال كل الخدمات في رسائل متتالية (أقل من 900 حرف) أو صفحة بصفحة.'
                    : 'Send all numbered 1..N services across <=900-char messages, or page by page with "next".'}
                </p>
              </div>
              <div className="inline-flex rounded-xl border border-stone-200 bg-white p-1">
                <button
                  type="button"
                  disabled={savingMode}
                  onClick={() => void handleMenuModeChange('chunked')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                    (data.dmMenuMode ?? 'chunked') === 'chunked'
                      ? 'bg-ink text-white shadow-sm'
                      : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  {editLang === 'ar' ? 'إرسال الكل مقسّم' : 'Chunked All'}
                </button>
                <button
                  type="button"
                  disabled={savingMode}
                  onClick={() => void handleMenuModeChange('paged')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                    data.dmMenuMode === 'paged'
                      ? 'bg-ink text-white shadow-sm'
                      : 'text-stone-600 hover:text-ink'
                  }`}
                >
                  {editLang === 'ar' ? 'صفحات ("التالي")' : 'Paged ("next")'}
                </button>
              </div>
            </div>
          )}

          {/* Primary Instagram DM Sequence Tabs + Collapsible Legacy Text Steps */}
          {(() => {
            const buttonKeySet = new Set<DmTemplateKey>(DM_BUTTON_TEMPLATE_KEYS);
            const primaryKeys = channel === 'whatsapp' ? WHATSAPP_FLOW_MESSAGE_KEYS : OPTION_B_MESSAGE_KEYS;
            const primarySet = new Set<DmTemplateKey>(primaryKeys);
            const legacySet = new Set<DmTemplateKey>(
              channel === 'whatsapp'
                ? (['booking_link_dm', 'greeting', 'booked_confirmation', 'handoff_reply'] as readonly DmTemplateKey[])
                : LEGACY_DM_MESSAGE_KEYS,
            );
            const hqMessageSet = new Set<DmTemplateKey>([
              'welcome_menu',
              'inquiry_prompt',
              'complaint_prompt',
              'closing_thanks',
            ]);
            const optionBTemplates = hqMode
              ? data.templates.filter((t) => hqMessageSet.has(t.key) && !buttonKeySet.has(t.key))
              : primaryKeys
                  .map((k) => data.templates.find((t) => t.key === k))
                  .filter((t): t is NonNullable<typeof t> => Boolean(t && !buttonKeySet.has(t.key)));
            const legacyTemplates = hqMode
              ? []
              : data.templates.filter(
                  (t) => !primarySet.has(t.key) && legacySet.has(t.key) && !buttonKeySet.has(t.key),
                );
            const isLegacyCustomized = legacyTemplates.some((t) => Boolean(t.overrides[editLang]));
            const renderStepTab = (tpl: (typeof data.templates)[number]) => {
              const isSelected = tpl.key === selectedKey;
              const childButtons = STEP_BUTTON_MAP[tpl.key] ?? [];
              const hasButtonCustom = childButtons.some((bk) =>
                Boolean(data.templates.find((x) => x.key === bk)?.overrides[editLang]),
              );
              const hasCustom = Boolean(tpl.overrides[editLang]) || hasButtonCustom;
              return (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={() => setSelectedKey(tpl.key)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                    isSelected
                      ? 'border-ink bg-ink text-white'
                      : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <span>{editLang === 'ar' ? tpl.labelAr : tpl.labelEn}</span>
                  {hasCustom && (
                    <span
                      title={editLang === 'ar' ? 'تم التعديل' : 'Customized'}
                      className={`h-2 w-2 rounded-full ${isSelected ? 'bg-emerald-500' : 'bg-emerald-600'}`}
                    />
                  )}
                </button>
              );
            };
            return (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  {optionBTemplates.map(renderStepTab)}
                  {legacyTemplates.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowLegacySteps((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                        showLegacySteps || (!primarySet.has(selectedKey) && legacySet.has(selectedKey))
                          ? 'border-stone-400 bg-stone-100 text-ink'
                          : 'border-dashed border-stone-300 bg-white text-stone-600 hover:bg-stone-50'
                      }`}
                    >
                      <ChevronDown
                        size={13}
                        className={`transition-transform ${
                          showLegacySteps || (!primarySet.has(selectedKey) && legacySet.has(selectedKey))
                            ? 'rotate-180'
                            : ''
                        }`}
                      />
                      <span>
                        {editLang === 'ar'
                          ? `رسائل أخرى (${legacyTemplates.length})`
                          : `More Steps (${legacyTemplates.length})`}
                      </span>
                      {isLegacyCustomized && <span className="h-2 w-2 rounded-full bg-emerald-600" />}
                    </button>
                  )}
                </div>
                {(showLegacySteps || (!primarySet.has(selectedKey) && legacySet.has(selectedKey))) &&
                  legacyTemplates.length > 0 && (
                  <div className="flex flex-wrap gap-2 rounded-xl border border-stone-200 bg-stone-50/70 p-2.5">
                    {legacyTemplates.map(renderStepTab)}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="grid gap-5 lg:grid-cols-12">
            {/* Left: Structured Template Editor */}
            <div className="space-y-3 lg:col-span-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-stone-600" dir={editLang === 'ar' ? 'rtl' : 'ltr'}>
                  {editLang === 'ar' ? activeSpec.descriptionAr : activeSpec.descriptionEn}
                </p>
                {(activeOverride || hasAssociatedButtonOverride) && (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                    {editLang === 'ar' ? 'نسخة مخصصة' : 'Customized'}
                  </span>
                )}
              </div>

              {activeSpec.allowedTokens.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                    {editLang === 'ar' ? 'اضغط لإضافة متغير ديناميكي مقفول' : 'Insert Locked Live Data Chip'}
                  </p>
                  {(() => {
                    const staticChips = activeSpec.allowedTokens.filter(
                      (c) => !/^service_\d+/.test(c.token),
                    );
                    const serviceChips = activeSpec.allowedTokens.filter((c) =>
                      /^service_\d+/.test(c.token),
                    );
                    const renderChipBtn = (chip: (typeof activeSpec.allowedTokens)[number]) => (
                      <button
                        key={chip.token}
                        type="button"
                        onClick={() => insertTokenAtCursor(chip.token)}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:border-ink hover:bg-stone-100"
                      >
                        <Lock size={10} className="text-stone-400" />
                        <span>+ {editLang === 'ar' ? chip.labelAr : chip.labelEn}</span>
                        <span className="font-mono text-[10px] text-stone-400">{`{${chip.token}}`}</span>
                      </button>
                    );
                    return (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-1.5">{staticChips.map(renderChipBtn)}</div>
                        {serviceChips.length > 0 && (
                          <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-2">
                            <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                              {editLang === 'ar'
                                ? `شرائح الخدمات الفردية (${Math.floor(serviceChips.length / 2)})`
                                : `Per-service locked chips (${Math.floor(serviceChips.length / 2)} active)`}
                            </p>
                            <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pr-1">
                              {serviceChips.map(renderChipBtn)}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Quick Emoji & Line-Break Helpers */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50/70 px-3 py-2">
                <div className="flex flex-wrap items-center gap-1">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      title={editLang === 'ar' ? `إضافة ${emoji}` : `Insert ${emoji}`}
                      aria-label={`Insert emoji ${emoji}`}
                      onClick={() => insertSnippetAtCursor(emoji)}
                      className="grid h-7 w-7 place-items-center rounded-lg border border-transparent bg-white text-sm transition hover:border-stone-300 hover:bg-stone-100"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => insertSnippetAtCursor('\n')}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 text-[11px] font-medium text-stone-700 hover:border-ink hover:bg-stone-100"
                  >
                    <CornerDownLeft size={11} />
                    {editLang === 'ar' ? '+ سطر جديد' : '+ New Line'}
                  </button>
                  <button
                    type="button"
                    onClick={() => insertSnippetAtCursor('\n\n')}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 text-[11px] font-medium text-stone-700 hover:border-ink hover:bg-stone-100"
                  >
                    {editLang === 'ar' ? '+ سطر فارغ' : '+ Blank Line'}
                  </button>
                </div>
              </div>

              <div>
                <FloatingSelectionToolbar
                  textareaRef={textareaRef}
                  value={draftText}
                  onChangeValue={(next) => {
                    setDraftText(next);
                    setLocalError('');
                  }}
                  extraActions={[
                    {
                      id: 'tok_name',
                      label: '{name}',
                      title: 'Replace with client name token',
                      onSelect: (_txt, range) => {
                        setDraftText((cur) => `${cur.slice(0, range.start)}{client_name}${cur.slice(range.end)}`);
                      },
                    },
                  ]}
                />
                <textarea
                  ref={textareaRef}
                  rows={8}
                  dir={editLang === 'ar' ? 'rtl' : 'ltr'}
                  value={draftText}
                  onFocus={() => {
                    lastCursorRef.current = { kind: 'textarea' };
                  }}
                  onChange={(e) => {
                    setDraftText(e.target.value);
                    setLocalError('');
                  }}
                  className="field-input min-h-[180px] w-full resize-y font-sans text-sm leading-6"
                />
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-stone-500">
                    {missingCriticalTokens.length > 0
                      ? editLang === 'ar'
                        ? 'ملاحظة: التفاصيل المهمة (مثل السعر/العربون/رابط الـ QR) تُضاف تلقائياً. يدعم الإيموجي وتقسيم السطور.'
                        : 'Essential info (deposit, slots, QR pass) auto-appends if omitted. Emojis & line breaks supported.'
                      : editLang === 'ar'
                        ? 'الرسالة جاهزة وتدعم الإيموجي وفواصل السطور (بحد أقصى سطرين متتاليين).'
                        : 'All essential placeholders included. Emojis & line breaks preserved.'}
                  </span>
                  <span
                    className={`font-mono font-semibold ${
                      (clientValidation?.ok ? clientValidation.bodyText.length : draftText.trim().length) >
                      activeSpec.maxLength
                        ? 'text-rose-600'
                        : (clientValidation?.ok ? clientValidation.bodyText.length : draftText.trim().length) >
                            activeSpec.maxLength * 0.85
                          ? 'text-amber-600'
                          : 'text-stone-500'
                    }`}
                  >
                    {clientValidation?.ok ? clientValidation.bodyText.length : draftText.trim().length} /{' '}
                    {activeSpec.maxLength}
                  </span>
                </div>
              </div>

              {/* Interactive Instagram DM Button Labels (Meta 20-char cap) */}
              {associatedButtonsState.length > 0 && (
                <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                      <MousePointerClick size={13} />
                      {editLang === 'ar' ? 'نصوص الأزرار التفاعلية (بحد أقصى 20 حرفاً)' : 'Interactive Button Labels (Max 20 chars)'}
                    </span>
                    <span className="text-[10.5px] text-stone-500">
                      {editLang === 'ar' ? 'حد إنستغرام الرسمي' : 'Meta IG Limit'}
                    </span>
                  </div>
                  <div className="space-y-2">
                    {associatedButtonsState.map((btn) => {
                      const overLimit = btn.charCount > btn.spec.maxLength;
                      return (
                        <div key={btn.spec.key} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <label
                              htmlFor={`dm-btn-${btn.spec.key}`}
                              className="font-medium text-stone-700"
                            >
                              {editLang === 'ar' ? btn.spec.labelAr : btn.spec.labelEn}
                            </label>
                            <span
                              className={`font-mono font-semibold ${
                                overLimit || !btn.validation.ok
                                  ? 'text-rose-600'
                                  : btn.charCount >= btn.spec.maxLength - 2
                                    ? 'text-amber-600'
                                    : 'text-stone-500'
                              }`}
                            >
                              {btn.charCount} / {btn.spec.maxLength}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              id={`dm-btn-${btn.spec.key}`}
                              type="text"
                              dir={editLang === 'ar' ? 'rtl' : 'ltr'}
                              value={btn.draft}
                              onChange={(e) => {
                                const val = e.target.value;
                                setButtonDrafts((prev) => ({ ...prev, [btn.spec.key]: val }));
                                setLocalError('');
                              }}
                              className={`field-input h-9 flex-1 text-xs ${
                                overLimit || !btn.validation.ok ? 'border-rose-400 focus:border-rose-500' : ''
                              }`}
                            />
                            {btn.draft.trim() !== btn.defaultText && (
                              <button
                                type="button"
                                title={editLang === 'ar' ? 'استعادة النص الافتراضي للزر' : 'Reset button text to default'}
                                onClick={() => {
                                  setButtonDrafts((prev) => ({ ...prev, [btn.spec.key]: btn.defaultText }));
                                  setLocalError('');
                                }}
                                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-500 hover:bg-stone-100 hover:text-ink"
                              >
                                <RotateCcw size={12} />
                              </button>
                            )}
                          </div>
                          {!btn.validation.ok && (
                            <p className="text-[11px] font-medium text-rose-600">{btn.validation.error}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Hardcoded Sample Value Guardrail Warning */}
              {overrideWarnings.length > 0 && (
                <div
                  dir={editLang === 'ar' ? 'rtl' : 'ltr'}
                  className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlert size={15} className="mt-0.5 shrink-0 text-amber-700" />
                    <div className="space-y-1">
                      <p className="font-semibold">
                        {editLang === 'ar'
                          ? 'تنبيه: كتبت قيمة ثابتة بدلاً من المتغير التلقائي'
                          : 'Heads up: hardcoded sample text detected'}
                      </p>
                      <p className="text-[11px] leading-4 text-amber-900">
                        {editLang === 'ar'
                          ? 'لو حذفت المتغير المقفول وكتبت نصاً ثابتاً، سيبقى نفس الرقم لكل العملاء. أعد ربطه بالمتغير التلقائي أو أكّد رغبتك في التجاوز.'
                          : 'Writing a literal price/service/handle freezes that sample for every client. Re-bind it to its live token or confirm the manual override.'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {overrideWarnings.map((w) => (
                      <button
                        key={`${w.token}:${w.matchedSample}`}
                        type="button"
                        onClick={() => handleRebindOverride(w.token, w.matchedSample)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        <Lock size={11} />
                        {editLang === 'ar'
                          ? `إعادة ربط "${w.matchedSample}" بـ {${w.token}}`
                          : `Re-bind "${w.matchedSample}" → {${w.token}}`}
                      </button>
                    ))}
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] font-medium text-amber-950">
                    <input
                      type="checkbox"
                      checked={manualOverrideAck}
                      onChange={(e) => setManualOverrideAck(e.target.checked)}
                      className="rounded border-amber-400"
                    />
                    <span>
                      {editLang === 'ar'
                        ? 'أفهم وأؤكد الاحتفاظ بالنص اليدوي الثابت بدلاً من المتغير التلقائي.'
                        : 'I understand and want to keep this manual text override instead of a live token.'}
                    </span>
                  </label>
                </div>
              )}

              {unlinkedOverrideHint && overrideWarnings.length === 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-[11px] text-stone-700">
                  <span>
                    {editLang === 'ar'
                      ? `تم فك قفل {${unlinkedOverrideHint.token}} — تقدر ترجّعه متغير تلقائي بضغطة واحدة.`
                      : `Unlinked {${unlinkedOverrideHint.token}}. Re-bind anytime so it stays dynamic.`}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRebindOverride(unlinkedOverrideHint.token, unlinkedOverrideHint.sample)}
                    className="rounded-lg border border-stone-300 bg-white px-2 py-0.5 font-semibold text-ink hover:bg-stone-100"
                  >
                    {editLang === 'ar' ? `إرجاع {${unlinkedOverrideHint.token}}` : `Restore {${unlinkedOverrideHint.token}}`}
                  </button>
                </div>
              )}

              {localError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                  {localError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={
                    saving ||
                    resetting ||
                    !isDirty ||
                    (isMainDirty && clientValidation ? !clientValidation.ok : false) ||
                    Boolean(firstInvalidButton) ||
                    (isMainDirty && overrideWarnings.length > 0 && !manualOverrideAck)
                  }
                  onClick={() => void handleSave()}
                  className="primary-button min-h-10 bg-ink px-4 py-2 text-xs disabled:opacity-50"
                >
                  <Save size={14} />
                  {saving
                    ? editLang === 'ar'
                      ? 'جارٍ الحفظ…'
                      : 'Saving…'
                    : editLang === 'ar'
                      ? 'حفظ التغييرات'
                      : 'Save Changes'}
                </button>

                {(activeOverride || hasAssociatedButtonOverride) && (
                  <button
                    type="button"
                    disabled={saving || resetting}
                    onClick={() => void handleReset(false)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                  >
                    <RotateCcw size={13} />
                    {editLang === 'ar' ? 'استعادة الافتراضي لهذه الخطوة' : 'Reset Step to Default'}
                  </button>
                )}

                {hasAnyOverride && !confirmResetAll && (
                  <button
                    type="button"
                    disabled={saving || resetting}
                    onClick={() => setConfirmResetAll(true)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                  >
                    <RotateCcw size={13} />
                    {editLang === 'ar' ? 'استعادة جميع الافتراضيات' : 'Reset All to Default'}
                  </button>
                )}

                {confirmResetAll && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => void handleReset(true)}
                      className="inline-flex h-10 items-center rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      {editLang === 'ar' ? 'تأكيد استعادة الكل' : 'Confirm Reset All'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmResetAll(false)}
                      className="inline-flex h-10 items-center rounded-xl border border-stone-200 px-3 text-xs text-stone-600 hover:bg-stone-50"
                    >
                      {editLang === 'ar' ? 'إلغاء' : 'Cancel'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Editable Narrow Mobile Preview with Locked Token Chips */}
            <div className="rounded-xl border border-stone-200 bg-stone-50 p-4 lg:col-span-6">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                  <Smartphone size={13} />
                  {editLang === 'ar' ? 'معاينة وتعديل مباشر (320px)' : 'Editable Mobile Preview (320px)'}
                </span>
                <button
                  type="button"
                  disabled={!isDirty}
                  onClick={handleResetPreview}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-700 transition hover:bg-stone-100 disabled:opacity-45"
                >
                  <RotateCcw size={11} />
                  {editLang === 'ar' ? 'إعادة المعاينة' : 'Reset preview'}
                </button>
              </div>

              <div className="mx-auto w-full max-w-[340px] overflow-hidden rounded-[24px] border border-stone-300 bg-white shadow-sm">
                {/* Mock IG DM phone header */}
                <div className="flex items-center justify-between border-b border-stone-200 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink text-[11px] font-bold text-white">
                      {(data.previewContext.storeName || 'Z').slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-ink">{data.previewContext.storeName}</p>
                      <p className="text-[10px] text-stone-500">
                        {channel === 'whatsapp' ? 'WhatsApp Business' : 'Instagram DM'}
                      </p>
                    </div>
                  </div>
                  <span className="h-2 w-2 rounded-full bg-emerald-500" title="Auto-reply active" />
                </div>

                {/* Narrow mobile DM editable thread canvas */}
                <div className="space-y-2.5 p-3">
                  <div className={`flex ${editLang === 'ar' ? 'justify-start' : 'justify-end'}`}>
                    <span className="inline-block rounded-2xl bg-gradient-to-tr from-indigo-600 to-purple-600 px-3 py-1.5 text-xs text-white">
                      {editLang === 'ar' ? 'هلا' : 'Hi, can I book?'}
                    </span>
                  </div>

                  <div className={`flex ${editLang === 'ar' ? 'justify-end' : 'justify-start'}`}>
                    <div
                      dir={editLang === 'ar' ? 'rtl' : 'ltr'}
                      className="w-full max-w-[96%] space-y-1 rounded-2xl border border-stone-200 bg-stone-50 px-2.5 py-2.5 text-[12.5px] leading-[1.45] text-ink"
                    >
                      {parsedLines.map((line, lineIdx) => {
                        const isBlankLine =
                          line.segments.length === 1 &&
                          line.segments[0].kind === 'text' &&
                          line.segments[0].value === '';
                        const singleTextOnly =
                          line.segments.length === 1 && line.segments[0].kind === 'text';

                        return (
                          <div
                            key={lineIdx}
                            className="group/line flex items-start gap-1 rounded-lg px-1 py-0.5 transition hover:bg-white/90 focus-within:bg-white focus-within:ring-1 focus-within:ring-stone-300"
                          >
                            <div
                              className={`min-w-0 flex-1 ${
                                singleTextOnly ? 'w-full' : 'flex flex-wrap items-center gap-1'
                              }`}
                            >
                              {line.segments.map((seg, segIdx) => {
                                if (seg.kind === 'token') {
                                  const dynMap = previewValues.dynamicValues as Record<string, string> | undefined;
                                  const rawField =
                                    dynMap && seg.token in dynMap
                                      ? dynMap[seg.token]
                                      : previewValues[seg.token as keyof typeof previewValues];
                                  const rawSample = String(typeof rawField === 'string' ? rawField : '').trim();
                                  const isBlockVal = rawSample.includes('\n');
                                  const label = getDmTokenLabel(seg.token, editLang);

                                  if (isBlockVal) {
                                    return (
                                      <div
                                        key={segIdx}
                                        title={`🔒 ${label} ({${seg.token}})`}
                                        className="my-0.5 w-full rounded-xl border border-indigo-200 bg-indigo-50/70 px-2.5 py-2 text-[11.5px] text-ink"
                                      >
                                        <div className="mb-1 flex items-center justify-between gap-1 text-[10px] font-semibold text-indigo-800">
                                          <span className="inline-flex items-center gap-1">
                                            <Lock size={10} />
                                            {label}
                                          </span>
                                          <button
                                            type="button"
                                            title={editLang === 'ar' ? 'فك القفل للتعديل اليدوي' : 'Unlock to edit manually'}
                                            onClick={() => handleAttemptUnlockChip(lineIdx, segIdx, seg.token)}
                                            className="rounded p-0.5 text-indigo-600 hover:bg-indigo-100"
                                          >
                                            <Unlock size={10} />
                                          </button>
                                        </div>
                                        <div className="whitespace-pre-wrap text-[11.5px] leading-4 text-ink">
                                          {rawSample.split('\n').map((sub, subIdx) => (
                                            <div key={subIdx} style={{ unicodeBidi: 'plaintext' }}>
                                              {sub}
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    );
                                  }

                                  return (
                                    <span
                                      key={segIdx}
                                      title={`🔒 ${label} ({${seg.token}}) — ${editLang === 'ar' ? 'مقفول: قيمة متغيرة تلقائياً' : 'Locked dynamic token'}`}
                                      className="inline-flex max-w-full items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-950 select-none"
                                    >
                                      <Lock size={9} className="shrink-0 text-indigo-600" />
                                      <span className="truncate max-w-[175px]" style={{ unicodeBidi: 'plaintext' }}>
                                        {rawSample || label}
                                      </span>
                                      {segIdx > 0 && (
                                        <button
                                          type="button"
                                          title={editLang === 'ar' ? 'تحريك للخلف' : 'Move left'}
                                          onClick={() => moveChipWithinLine(lineIdx, segIdx, -1)}
                                          className="rounded p-0.5 text-indigo-600 hover:bg-indigo-100"
                                        >
                                          <ArrowLeft size={9} />
                                        </button>
                                      )}
                                      {segIdx < line.segments.length - 1 && (
                                        <button
                                          type="button"
                                          title={editLang === 'ar' ? 'تحريك للأمام' : 'Move right'}
                                          onClick={() => moveChipWithinLine(lineIdx, segIdx, 1)}
                                          className="rounded p-0.5 text-indigo-600 hover:bg-indigo-100"
                                        >
                                          <ArrowRight size={9} />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        title={editLang === 'ar' ? 'فك القفل (تجاوز يدوي)' : 'Unlock / override manually'}
                                        onClick={() => handleAttemptUnlockChip(lineIdx, segIdx, seg.token)}
                                        className="rounded p-0.5 text-indigo-500 hover:bg-indigo-100 hover:text-amber-700"
                                      >
                                        <Unlock size={9} />
                                      </button>
                                    </span>
                                  );
                                }

                                // Editable text segment (CSS auto-sizing wrapped textarea for seamless RTL/LTR + emoji editing)
                                return (
                                  <span
                                    key={segIdx}
                                    className={`inline-grid align-middle ${
                                      singleTextOnly ? 'w-full' : 'min-w-[20px] max-w-full'
                                    }`}
                                  >
                                    <span
                                      aria-hidden="true"
                                      style={{ unicodeBidi: 'plaintext' }}
                                      className="invisible col-start-1 row-start-1 min-h-[20px] whitespace-pre-wrap break-words px-0.5 text-[12.5px] leading-[1.45]"
                                    >
                                      {seg.value || (isBlankLine ? 'blank' : ' ')}
                                    </span>
                                    <textarea
                                      rows={1}
                                      dir={editLang === 'ar' ? 'rtl' : 'ltr'}
                                      style={{ unicodeBidi: 'plaintext' }}
                                      value={seg.value}
                                      placeholder={
                                        isBlankLine
                                          ? editLang === 'ar'
                                            ? 'سطر فارغ (اكتب هنا…)'
                                            : 'Blank line…'
                                          : ''
                                      }
                                      onFocus={(e) => {
                                        lastCursorRef.current = {
                                          kind: 'preview',
                                          lineIdx,
                                          segIdx,
                                          pos: e.currentTarget.selectionStart ?? seg.value.length,
                                        };
                                      }}
                                      onClick={(e) => {
                                        lastCursorRef.current = {
                                          kind: 'preview',
                                          lineIdx,
                                          segIdx,
                                          pos: e.currentTarget.selectionStart ?? seg.value.length,
                                        };
                                      }}
                                      onKeyUp={(e) => {
                                        lastCursorRef.current = {
                                          kind: 'preview',
                                          lineIdx,
                                          segIdx,
                                          pos: e.currentTarget.selectionStart ?? seg.value.length,
                                        };
                                      }}
                                      onChange={(e) => {
                                        lastCursorRef.current = {
                                          kind: 'preview',
                                          lineIdx,
                                          segIdx,
                                          pos: e.currentTarget.selectionStart ?? e.target.value.length,
                                        };
                                        updatePreviewSegmentText(lineIdx, segIdx, e.target.value);
                                      }}
                                      className="col-start-1 row-start-1 w-full resize-none overflow-hidden bg-transparent px-0.5 text-[12.5px] leading-[1.45] text-ink outline-none placeholder:text-[10.5px] placeholder:italic placeholder:text-stone-400"
                                    />
                                  </span>
                                );
                              })}
                            </div>

                            {/* Per-line reorder / spacing / delete controls */}
                            <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition group-hover/line:opacity-100 group-focus-within/line:opacity-100">
                              <button
                                type="button"
                                disabled={lineIdx === 0}
                                title={editLang === 'ar' ? 'نقل السطر لأعلى' : 'Move line up'}
                                onClick={() => movePreviewLine(lineIdx, -1)}
                                className="rounded p-0.5 text-stone-500 hover:bg-stone-200 hover:text-ink disabled:opacity-25"
                              >
                                <ArrowUp size={10} />
                              </button>
                              <button
                                type="button"
                                disabled={lineIdx === parsedLines.length - 1}
                                title={editLang === 'ar' ? 'نقل السطر لأسفل' : 'Move line down'}
                                onClick={() => movePreviewLine(lineIdx, 1)}
                                className="rounded p-0.5 text-stone-500 hover:bg-stone-200 hover:text-ink disabled:opacity-25"
                              >
                                <ArrowDown size={10} />
                              </button>
                              <button
                                type="button"
                                title={editLang === 'ar' ? 'إضافة سطر فارغ أسفله' : 'Add blank line below'}
                                onClick={() => addBlankLineAfter(lineIdx)}
                                className="rounded p-0.5 text-stone-500 hover:bg-stone-200 hover:text-ink"
                              >
                                <CornerDownLeft size={10} />
                              </button>
                              {parsedLines.length > 1 && (
                                <button
                                  type="button"
                                  title={editLang === 'ar' ? 'حذف السطر' : 'Remove line'}
                                  onClick={() => removePreviewLine(lineIdx)}
                                  className="rounded p-0.5 text-stone-400 hover:bg-rose-100 hover:text-rose-700"
                                >
                                  <Trash2 size={10} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}

                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => addBlankLineAfter(parsedLines.length - 1)}
                          className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2 py-0.5 text-[10.5px] font-medium text-stone-600 hover:border-stone-400 hover:text-ink"
                        >
                          <Plus size={10} />
                          {editLang === 'ar' ? 'إضافة سطر' : 'Add line'}
                        </button>
                      </div>

                      {/* Automatic safety fallback lines preview (when required facts are omitted above) */}
                      {detailedPreview.appendedFallbackLines.length > 0 && (
                        <div className="mt-2 rounded-xl border border-dashed border-amber-300 bg-amber-50/70 p-2 text-[11px] text-amber-950">
                          <p className="mb-1 text-[10px] font-semibold text-amber-800">
                            {editLang === 'ar'
                              ? '🛡 بيانات أساسية تُضاف تلقائياً أسفل الرسالة:'
                              : '🛡 Auto-added required booking info:'}
                          </p>
                          <div className="space-y-0.5 whitespace-pre-wrap leading-4">
                            {detailedPreview.appendedFallbackLines.map((fb, idx) => (
                              <div key={idx} style={{ unicodeBidi: 'plaintext' }}>
                                {fb}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Live interactive IG DM button stack preview */}
                      {associatedButtonsState.length > 0 && (
                        <div className="mt-2 space-y-1.5 border-t border-stone-200/80 pt-2">
                          {associatedButtonsState.map((btn) => {
                            const isUrlBtn = btn.spec.key === 'btn_book' || btn.spec.key === 'btn_open_qr';
                            const labelText =
                              btn.normalizedDraft || btn.defaultText;
                            return (
                              <button
                                key={btn.spec.key}
                                type="button"
                                onClick={() => {
                                  const el = document.getElementById(`dm-btn-${btn.spec.key}`);
                                  el?.focus();
                                }}
                                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2 text-center text-[12px] font-semibold text-ink shadow-2xs transition hover:border-ink hover:bg-stone-100"
                              >
                                <span className="truncate" style={{ unicodeBidi: 'plaintext' }}>
                                  {labelText}
                                </span>
                                {isUrlBtn && <ExternalLink size={11} className="shrink-0 text-stone-400" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <p className="mt-2.5 text-center text-[10px] text-stone-500">
                {editLang === 'ar'
                  ? 'أي تعديل في النص أو الفواصل أو الإيموجي ينعكس فوراً في القالب بدون المساس بالمتغيرات المقفولة (🔒).'
                  : 'Text, emojis, spacing, and line order sync two-way while keeping dynamic tokens locked (🔒).'}
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </WrapperTag>
  );
}
