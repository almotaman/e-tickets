import { Check, Copy, Sparkles } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  computeHoldProgress,
  computeRubberBandOffset,
  computeStepFillRatio,
  computeSwipeRevealState,
  type InputRequirementItem,
} from '../../shared/microinteractions.ts';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

/* ── 09 Particle Feedback (360ms decorative spark burst) ── */
const BURST_COLORS = ['#10b981', '#f59e0b', '#8b5e68', '#6366f1', '#14b8a6', '#f43f5e'];

export function triggerParticleBurst(
  target: HTMLElement | null | undefined,
  options?: { color?: string; count?: number },
) {
  if (!target || typeof document === 'undefined' || prefersReducedMotion()) return;
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const count = Math.min(12, Math.max(5, options?.count ?? 8));

  const container = document.createElement('div');
  container.setAttribute('aria-hidden', 'true');
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  container.style.width = '0';
  container.style.height = '0';
  container.style.pointerEvents = 'none';
  container.style.zIndex = '9999';
  document.body.appendChild(container);

  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (i % 2 === 0 ? -0.14 : 0.14);
    const dist = 18 + (i % 3) * 5;
    const tx = Math.cos(angle) * dist;
    const ty = Math.sin(angle) * dist;
    const spark = document.createElement('span');
    spark.style.position = 'fixed';
    spark.style.left = `${cx}px`;
    spark.style.top = `${cy}px`;
    spark.style.width = i % 2 === 0 ? '6px' : '5px';
    spark.style.height = i % 2 === 0 ? '6px' : '5px';
    spark.style.borderRadius = i % 3 === 0 ? '2px' : '9999px';
    spark.style.background = options?.color || BURST_COLORS[i % BURST_COLORS.length];
    spark.style.transform = 'translate(-50%, -50%) scale(0.9)';
    spark.style.opacity = '1';
    container.appendChild(spark);

    spark.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.85) rotate(0deg)', opacity: 1 },
        {
          transform: `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(0.15) rotate(${i % 2 === 0 ? 90 : -90}deg)`,
          opacity: 0,
        },
      ],
      {
        duration: 360,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      },
    );
  }

  window.setTimeout(() => {
    container.remove();
  }, 390);
}

/* ── 02 Connected Progress Indicators (220ms animated connector line) ── */
export function ConnectedStepRail({
  steps,
  activeIndex,
  orientation = 'horizontal',
  compact = false,
  className = '',
}: {
  steps: Array<{ label: string }>;
  activeIndex: number;
  orientation?: 'horizontal' | 'vertical';
  compact?: boolean;
  className?: string;
}) {
  const ratio = computeStepFillRatio(steps.length, activeIndex);
  const clampedActive = Math.max(0, Math.min(steps.length - 1, activeIndex));

  if (orientation === 'vertical') {
    return (
      <div
        className={`relative flex flex-col justify-between gap-4 ${className}`}
        aria-label="Progress steps"
      >
        {/* Background track */}
        <div
          aria-hidden="true"
          className="absolute start-[13px] top-3.5 bottom-3.5 w-[2px] rounded-full bg-stone-200"
        >
          <div
            className="h-full w-full origin-top rounded-full bg-ink transition-transform duration-[220ms] ease-out"
            style={{ transform: `scaleY(${ratio})` }}
          />
        </div>
        {steps.map((step, idx) => {
          const done = idx < clampedActive;
          const active = idx === clampedActive;
          return (
            <div key={step.label} className="relative z-10 flex items-center gap-3">
              <span
                className={`grid h-7 w-7 shrink-0 place-items-center rounded-full border text-[11px] font-bold transition-all duration-[220ms] ${
                  done
                    ? 'border-ink bg-ink text-white scale-100'
                    : active
                      ? 'border-ink bg-white text-ink ring-4 ring-stone-200/70'
                      : 'border-stone-200 bg-white text-stone-400'
                }`}
              >
                {done ? <Check size={13} strokeWidth={2.75} /> : idx + 1}
              </span>
              <span
                className={`text-xs font-semibold transition-colors ${
                  active || done ? 'text-ink' : 'text-stone-400'
                }`}
              >
                {step.label}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className={`relative flex items-center ${compact ? 'gap-4' : 'w-full justify-between'} ${className}`}
      aria-label="Progress steps"
    >
      {/* Horizontal connector track spanning between center of first & last nodes */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 h-[2px] rounded-full bg-stone-200 ${
          compact ? 'start-3 end-3' : 'start-4 end-4'
        }`}
      >
        <div
          className="h-full w-full origin-left rtl:origin-right rounded-full bg-ink transition-transform duration-[220ms] ease-out"
          style={{ transform: `scaleX(${ratio})` }}
        />
      </div>

      {steps.map((step, idx) => {
        const done = idx < clampedActive;
        const active = idx === clampedActive;
        const nodeSize = compact ? 'h-6 w-6 text-[10px]' : 'h-7 w-7 text-[11px]';
        return (
          <div key={step.label} className="relative z-10 flex items-center gap-1.5">
            <span
              title={step.label}
              className={`grid ${nodeSize} shrink-0 place-items-center rounded-full border font-bold transition-all duration-[220ms] ${
                done
                  ? 'border-ink bg-ink text-white'
                  : active
                    ? 'border-ink bg-white text-ink ring-2 ring-stone-200'
                    : 'border-stone-200 bg-white text-stone-400'
              }`}
            >
              {done ? <Check size={compact ? 11 : 13} strokeWidth={2.75} /> : idx + 1}
            </span>
            {!compact && (
              <span
                className={`hidden whitespace-nowrap text-xs font-semibold sm:inline ${
                  active || done ? 'text-ink' : 'text-stone-400'
                }`}
              >
                {step.label}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ── 03 Skeleton Transition (smooth crossfade, same bounds, zero CLS) ── */
export function SkeletonTransition({
  loading,
  skeleton,
  children,
  className = '',
}: {
  loading: boolean;
  skeleton: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [keepSkeleton, setKeepSkeleton] = useState(loading);
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    if (loading) {
      setKeepSkeleton(true);
      setFadingOut(false);
      return;
    }
    if (keepSkeleton) {
      setFadingOut(true);
      const t = window.setTimeout(() => {
        setKeepSkeleton(false);
        setFadingOut(false);
      }, 210);
      return () => window.clearTimeout(t);
    }
  }, [loading, keepSkeleton]);

  if (loading && !children) {
    return <div className={className}>{skeleton}</div>;
  }

  return (
    <div className={`grid ${className}`}>
      {keepSkeleton && (
        <div
          aria-hidden={!loading}
          className={`[grid-area:1/1] transition-opacity duration-200 ${
            fadingOut || !loading ? 'pointer-events-none opacity-0' : 'opacity-100'
          }`}
        >
          {skeleton}
        </div>
      )}
      {!loading && (
        <div className="[grid-area:1/1] zahya-content-reveal min-w-0">{children}</div>
      )}
    </div>
  );
}

/* ── 04 Live Input Feedback (real-time segmented readiness + checkmarks) ── */
export function LiveInputRequirements({
  items,
  compact = false,
  className = '',
}: {
  items: InputRequirementItem[];
  compact?: boolean;
  className?: string;
}) {
  if (items.length === 0) return null;
  const metCount = items.filter((i) => i.met).length;
  const allMet = metCount === items.length;

  return (
    <div className={`space-y-2 ${className}`} aria-live="polite">
      {/* Segmented bar */}
      <div className="flex gap-1.5" aria-hidden="true">
        {items.map((item) => (
          <div key={item.id} className="h-1 flex-1 overflow-hidden rounded-full bg-stone-200">
            <div
              className={`h-full rounded-full transition-all duration-200 ease-out ${
                item.met
                  ? allMet
                    ? 'w-full bg-emerald-500'
                    : 'w-full bg-amber-500'
                  : 'w-0 bg-stone-300'
              }`}
            />
          </div>
        ))}
      </div>

      {/* Live requirement pills */}
      <div className={`flex flex-wrap gap-x-3 gap-y-1 ${compact ? 'text-[10.5px]' : 'text-[11px]'}`}>
        {items.map((item) => (
          <span
            key={item.id}
            className={`inline-flex items-center gap-1.5 font-medium transition-colors duration-200 ${
              item.met ? 'text-emerald-700' : 'text-stone-400'
            }`}
          >
            <span
              className={`grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border transition-all duration-200 ${
                item.met
                  ? 'scale-105 border-emerald-500 bg-emerald-500 text-white'
                  : 'border-stone-300 bg-white'
              }`}
            >
              {item.met && <Check size={9} strokeWidth={3} />}
            </span>
            <span>{item.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/* ── 05 Elastic Overscroll (subtle rubber-band boundary pull & spring back) ── */
export function useElasticOverscroll<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion()) return;

    let startY = 0;
    let pulling = false;
    let currentOffset = 0;
    let wheelTimer: number | undefined;

    const applyOffset = (y: number, springBack: boolean) => {
      currentOffset = y;
      el.style.transition = springBack
        ? 'transform 340ms cubic-bezier(0.22, 1.25, 0.36, 1)'
        : 'none';
      el.style.transform = y === 0 ? '' : `translate3d(0, ${y.toFixed(1)}px, 0)`;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      startY = e.touches[0].clientY;
      pulling = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const dy = e.touches[0].clientY - startY;
      const atTop = el.scrollTop <= 0;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      if ((atTop && dy > 0) || (atBottom && dy < 0)) {
        pulling = true;
        applyOffset(computeRubberBandOffset(dy, 26, 140), false);
      } else if (pulling) {
        pulling = false;
        applyOffset(0, true);
      }
    };

    const onTouchEnd = () => {
      if (currentOffset !== 0) {
        pulling = false;
        applyOffset(0, true);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const atTop = el.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && e.deltaY > 0;
      if (!atTop && !atBottom) return;
      const impulse = computeRubberBandOffset(-e.deltaY * 0.45, 16, 110);
      applyOffset(impulse, false);
      window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => applyOffset(0, true), 90);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });

    return () => {
      window.clearTimeout(wheelTimer);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
      el.style.transform = '';
      el.style.transition = '';
    };
  }, []);

  return ref;
}

/* ── 06 Swipe Actions (drag -> progressive reveal -> snap) ── */
export function SwipeActionRow({
  actionLabel,
  actionIcon,
  actionTone = 'emerald',
  onAction,
  disabled = false,
  actionWidthPx = 88,
  className = '',
  children,
}: {
  actionLabel: string;
  actionIcon?: ReactNode;
  actionTone?: 'emerald' | 'rose' | 'ink';
  onAction: () => void;
  disabled?: boolean;
  actionWidthPx?: number;
  className?: string;
  children: ReactNode;
}) {
  const [offsetPx, setOffsetPx] = useState(0);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [snappedOpen, setSnappedOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; active: boolean; isRtl: boolean } | null>(null);

  const toneBg =
    actionTone === 'rose'
      ? 'bg-rose-600 text-white'
      : actionTone === 'ink'
        ? 'bg-ink text-white'
        : 'bg-emerald-600 text-white';

  useEffect(() => {
    if (!snappedOpen) return;
    const onOutside = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setSnappedOpen(false);
        setOffsetPx(0);
        setProgress(0);
      }
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [snappedOpen]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || e.pointerType === 'mouse' && (e.target as HTMLElement).closest('button,a,input,select,textarea')) {
      return;
    }
    const isRtl =
      rootRef.current && getComputedStyle(rootRef.current).direction === 'rtl';
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      active: false,
      isRtl: Boolean(isRtl),
    };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (!start.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        dragStartRef.current = null;
        return;
      }
      if (Math.abs(dx) < 8) return;
      start.active = true;
      setDragging(true);
    }
    const base = snappedOpen ? (start.isRtl ? actionWidthPx : -actionWidthPx) : 0;
    const state = computeSwipeRevealState(dx + base, start.isRtl, actionWidthPx);
    setOffsetPx(state.offsetPx);
    setProgress(state.revealProgress);
  };

  const finishDrag = (clientX?: number) => {
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!start || !start.active) return;
    setDragging(false);
    const dx = typeof clientX === 'number' ? clientX - start.x : 0;
    const base = snappedOpen ? (start.isRtl ? actionWidthPx : -actionWidthPx) : 0;
    const state = computeSwipeRevealState(dx + base, start.isRtl, actionWidthPx);
    if (state.shouldTrigger) {
      triggerParticleBurst(rootRef.current);
      setSnappedOpen(false);
      setOffsetPx(0);
      setProgress(0);
      onAction();
      return;
    }
    if (state.shouldSnapOpen) {
      setSnappedOpen(true);
      setOffsetPx(start.isRtl ? actionWidthPx : -actionWidthPx);
      setProgress(1);
    } else {
      setSnappedOpen(false);
      setOffsetPx(0);
      setProgress(0);
    }
  };

  if (disabled) return <div className={className}>{children}</div>;

  return (
    <div
      ref={rootRef}
      className={`relative overflow-hidden ${className}`}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishDrag(e.clientX)}
      onPointerCancel={() => finishDrag()}
    >
      {/* Underlying progressively revealed action button */}
      <button
        type="button"
        onClick={(e) => {
          triggerParticleBurst(e.currentTarget);
          setSnappedOpen(false);
          setOffsetPx(0);
          setProgress(0);
          onAction();
        }}
        tabIndex={snappedOpen ? 0 : -1}
        aria-label={actionLabel}
        className={`absolute inset-y-0 end-0 flex flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition-opacity ${toneBg}`}
        style={{
          width: `${actionWidthPx}px`,
          opacity: Math.max(0.0, progress),
          pointerEvents: progress > 0.15 ? 'auto' : 'none',
        }}
      >
        <span
          className="inline-flex flex-col items-center gap-0.5"
          style={{ transform: `scale(${0.75 + progress * 0.25})` }}
        >
          {actionIcon}
          <span>{actionLabel}</span>
        </span>
      </button>

      {/* Foreground sliding content */}
      <div
        className="relative z-10 bg-inherit"
        style={{
          transform: offsetPx === 0 ? undefined : `translate3d(${offsetPx.toFixed(1)}px, 0, 0)`,
          transition: dragging ? 'none' : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {children}
      </div>
    </div>
  );
}

/* ── 07 Hold to Confirm (1.2s liquid fill sweep; early release cancels) ── */
export function HoldToConfirmButton({
  label,
  holdingLabel,
  icon,
  onConfirm,
  holdDurationMs = 1200,
  disabled = false,
  compact = false,
  ariaLabel,
  className = '',
}: {
  label?: string;
  holdingLabel?: string;
  icon?: ReactNode;
  onConfirm: () => void | Promise<void>;
  holdDurationMs?: number;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [remaining, setRemaining] = useState(computeHoldProgress(0, holdDurationMs).remainingSecondsLabel);
  const [confirmedFlash, setConfirmedFlash] = useState(false);

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const doneRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setHolding(false);
    setProgress(0);
    setRemaining(computeHoldProgress(0, holdDurationMs).remainingSecondsLabel);
    doneRef.current = false;
  }, [holdDurationMs]);

  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  const startHold = useCallback(() => {
    if (disabled || confirmedFlash || rafRef.current !== null) return;
    doneRef.current = false;
    setHolding(true);
    startRef.current = performance.now();

    const tick = (now: number) => {
      const state = computeHoldProgress(now - startRef.current, holdDurationMs);
      setProgress(state.progress);
      setRemaining(state.remainingSecondsLabel);
      if (state.completed && !doneRef.current) {
        doneRef.current = true;
        rafRef.current = null;
        setHolding(false);
        setConfirmedFlash(true);
        navigator.vibrate?.(45);
        triggerParticleBurst(btnRef.current, { color: '#e11d48', count: 7 });
        void Promise.resolve(onConfirm()).finally(() => {
          window.setTimeout(() => {
            setConfirmedFlash(false);
            setProgress(0);
            setRemaining(computeHoldProgress(0, holdDurationMs).remainingSecondsLabel);
          }, 320);
        });
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [confirmedFlash, disabled, holdDurationMs, onConfirm]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) startHold();
    }
  };

  const onKeyUp = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') {
      if (!doneRef.current) cancelHold();
    }
  };

  return (
    <button
      ref={btnRef}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel || label || 'Hold to confirm'}
      title={holding ? `Release to cancel (${remaining})` : `Hold ${(holdDurationMs / 1000).toFixed(1)}s to confirm`}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        startHold();
      }}
      onPointerUp={() => {
        if (!doneRef.current) cancelHold();
      }}
      onPointerLeave={() => {
        if (holding && !doneRef.current) cancelHold();
      }}
      onPointerCancel={() => {
        if (!doneRef.current) cancelHold();
      }}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onContextMenu={(e) => {
        if (holding) e.preventDefault();
      }}
      style={{ userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'none' }}
      className={`relative inline-flex items-center justify-center overflow-hidden rounded-xl border font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
        compact ? 'h-9 min-w-[36px] px-2.5 text-xs' : 'min-h-10 px-4 py-2 text-xs'
      } ${
        confirmedFlash
          ? 'border-rose-700 bg-rose-700 text-white'
          : 'border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-50'
      } ${className}`}
    >
      {/* Liquid fill sweep */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 origin-left rtl:origin-right bg-rose-600"
        style={{
          transform: `scaleX(${confirmedFlash ? 1 : progress})`,
          transition: holding ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      />
      <span
        className={`relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap ${
          progress > 0.45 || confirmedFlash ? 'text-white' : ''
        }`}
      >
        {confirmedFlash ? (
          <Check size={13} strokeWidth={2.75} />
        ) : (
          icon
        )}
        {!compact && (
          <span>
            {confirmedFlash
              ? 'Done'
              : holding
                ? `${holdingLabel || label || 'Hold'} · ${remaining}`
                : label || 'Hold to confirm'}
          </span>
        )}
        {compact && holding && (
          <span className="font-mono text-[10px] font-bold">{remaining}</span>
        )}
      </span>
    </button>
  );
}

/* ── 08 Floating Selection Toolbar (anchored above selected textarea text) ── */
export interface FloatingToolbarAction {
  id: string;
  label: string;
  title?: string;
  onSelect: (selectedText: string, range: { start: number; end: number }) => void;
}

export function FloatingSelectionToolbar({
  textareaRef,
  value,
  onChangeValue,
  extraActions = [],
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChangeValue: (next: string) => void;
  extraActions?: FloatingToolbarAction[];
}) {
  const [coords, setCoords] = useState<{ top: number; left: number; text: string; start: number; end: number } | null>(null);
  const [copiedFlash, setCopiedFlash] = useState(false);

  const measureSelection = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta || document.activeElement !== ta) {
      setCoords(null);
      return;
    }
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end <= start) {
      setCoords(null);
      return;
    }
    const selectedText = value.slice(start, end);
    if (!selectedText.trim()) {
      setCoords(null);
      return;
    }

    const rect = ta.getBoundingClientRect();
    const cs = getComputedStyle(ta);
    const mirror = document.createElement('div');
    mirror.style.position = 'fixed';
    mirror.style.visibility = 'hidden';
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.wordWrap = 'break-word';
    mirror.style.overflow = 'hidden';
    mirror.style.pointerEvents = 'none';
    mirror.style.width = `${ta.clientWidth}px`;
    mirror.style.fontFamily = cs.fontFamily;
    mirror.style.fontSize = cs.fontSize;
    mirror.style.fontWeight = cs.fontWeight;
    mirror.style.lineHeight = cs.lineHeight;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.padding = cs.padding;
    mirror.style.boxSizing = 'border-box';
    mirror.style.direction = cs.direction;

    const before = document.createTextNode(value.slice(0, start));
    const span = document.createElement('span');
    span.textContent = selectedText.slice(0, 60) || '.';
    mirror.appendChild(before);
    mirror.appendChild(span);
    document.body.appendChild(mirror);

    const mirrorRect = mirror.getBoundingClientRect();
    const spanRect = span.getBoundingClientRect();
    const relTop = spanRect.top - mirrorRect.top - ta.scrollTop;
    const relLeft = spanRect.left - mirrorRect.left + Math.min(spanRect.width, 160) / 2;
    mirror.remove();

    const screenTop = Math.max(48, Math.min(rect.bottom - 12, rect.top + relTop - 10));
    const screenLeft = Math.max(120, Math.min(window.innerWidth - 120, rect.left + relLeft));

    setCoords({ top: screenTop, left: screenLeft, text: selectedText, start, end });
  }, [textareaRef, value]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const handleEvent = () => window.requestAnimationFrame(measureSelection);
    const hide = () => setCoords(null);
    ta.addEventListener('mouseup', handleEvent);
    ta.addEventListener('keyup', handleEvent);
    ta.addEventListener('select', handleEvent);
    ta.addEventListener('blur', hide);
    ta.addEventListener('scroll', hide);
    return () => {
      ta.removeEventListener('mouseup', handleEvent);
      ta.removeEventListener('keyup', handleEvent);
      ta.removeEventListener('select', handleEvent);
      ta.removeEventListener('blur', hide);
      ta.removeEventListener('scroll', hide);
    };
  }, [measureSelection, textareaRef]);

  if (!coords) return null;

  const wrapSelection = (before: string, after: string) => {
    const next =
      value.slice(0, coords.start) + before + coords.text + after + value.slice(coords.end);
    onChangeValue(next);
    setCoords(null);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const preventBlur = (e: ReactMouseEvent<HTMLButtonElement>) => e.preventDefault();

  return (
    <div
      role="toolbar"
      aria-label="Selection formatting toolbar"
      className="zahya-toolbar-pop fixed z-[70] flex items-center gap-0.5 rounded-xl border border-stone-700 bg-stone-900 px-1.5 py-1 text-white shadow-xl"
      style={{ top: `${coords.top}px`, left: `${coords.left}px`, transform: 'translate(-50%, -100%)' }}
    >
      <button
        type="button"
        onMouseDown={preventBlur}
        onClick={() => wrapSelection('*', '*')}
        title="Bold"
        className="rounded-lg px-2 py-1 text-xs font-bold hover:bg-white/15"
      >
        B
      </button>
      <button
        type="button"
        onMouseDown={preventBlur}
        onClick={() => wrapSelection('_', '_')}
        title="Italic"
        className="rounded-lg px-2 py-1 text-xs italic hover:bg-white/15"
      >
        I
      </button>
      <button
        type="button"
        onMouseDown={preventBlur}
        onClick={() => wrapSelection('✨ ', ' ✨')}
        title="Highlight"
        className="rounded-lg px-1.5 py-1 hover:bg-white/15"
      >
        <Sparkles size={12} />
      </button>
      <button
        type="button"
        onMouseDown={preventBlur}
        onClick={() => {
          void navigator.clipboard?.writeText(coords.text).catch(() => {});
          setCopiedFlash(true);
          window.setTimeout(() => setCopiedFlash(false), 1200);
        }}
        title="Copy"
        className="rounded-lg px-1.5 py-1 hover:bg-white/15"
      >
        {copiedFlash ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
      </button>
      {extraActions.map((act) => (
        <button
          key={act.id}
          type="button"
          onMouseDown={preventBlur}
          onClick={() => {
            act.onSelect(coords.text, { start: coords.start, end: coords.end });
            setCoords(null);
          }}
          title={act.title || act.label}
          className="rounded-lg border-s border-white/15 px-2 py-1 text-[10.5px] font-semibold text-amber-200 hover:bg-white/15"
        >
          {act.label}
        </button>
      ))}
    </div>
  );
}

/* ── 10 Multi-Selection Stacking Deck ── */
export function StackedSelectionDeck({
  items,
  maxVisible = 3,
}: {
  items: Array<{ id: string; title: string; imageUrl?: string }>;
  maxVisible?: number;
}) {
  if (items.length === 0) return null;
  const visible = items.slice(-maxVisible);
  const rotations = visible.length === 1 ? [0] : visible.length === 2 ? [-8, 5] : [-10, 0, 9];

  return (
    <div className="relative flex h-10 w-12 shrink-0 items-center justify-center" aria-hidden="true">
      {visible.map((item, idx) => {
        const rot = rotations[idx] ?? 0;
        const shiftX = (idx - (visible.length - 1) / 2) * 5;
        return (
          <div
            key={item.id}
            className="absolute h-9 w-8 overflow-hidden rounded-lg border-2 border-white bg-stone-200 shadow-md transition-transform duration-200 ease-out"
            style={{
              transform: `translateX(${shiftX}px) rotate(${rot}deg)`,
              zIndex: idx + 1,
            }}
          >
            {item.imageUrl ? (
              <img src={item.imageUrl} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="grid h-full w-full place-items-center bg-stone-700 text-[10px] font-bold text-white">
                {(item.title || '•').slice(0, 1).toUpperCase()}
              </span>
            )}
          </div>
        );
      })}
      <span
        key={items.length}
        className="zahya-badge-pop absolute -top-1.5 -end-1.5 z-20 grid h-5 min-w-[20px] place-items-center rounded-full border-2 border-ink bg-white px-1 text-[10px] font-bold text-ink shadow-sm tabular-nums"
      >
        {items.length}
      </span>
    </div>
  );
}

/* ── 11 Empty-State Transition (collapse 200ms -> rise 220ms) ── */
export function AnimatedEmptyTransition({
  count,
  empty,
  children,
  className = '',
}: {
  count: number;
  empty: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const prevCountRef = useRef(count);
  const [phase, setPhase] = useState<'content' | 'collapsing' | 'empty'>(
    count === 0 ? 'empty' : 'content',
  );
  const lastContentRef = useRef<ReactNode>(count > 0 ? children : null);

  if (count > 0) {
    lastContentRef.current = children;
  }

  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = count;
    if (count > 0) {
      setPhase('content');
      return;
    }
    if (prev > 0 && count === 0 && !prefersReducedMotion()) {
      setPhase('collapsing');
      const t = window.setTimeout(() => setPhase('empty'), 200);
      return () => window.clearTimeout(t);
    }
    setPhase('empty');
  }, [count]);

  if (phase === 'content') {
    return <div className={className}>{children}</div>;
  }

  if (phase === 'collapsing') {
    return <div className={`zahya-collapse-out ${className}`}>{lastContentRef.current}</div>;
  }

  return <div className={`zahya-empty-rise ${className}`}>{empty}</div>;
}
