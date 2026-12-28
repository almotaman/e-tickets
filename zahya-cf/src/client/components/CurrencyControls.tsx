import { Plus } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import {
  cleanCurrencyCode,
  parseCurrencyMode,
  serializeCurrencyMode,
  WORLD_CURRENCIES,
} from '../../shared/pricing.ts';
import type { CurrencyMode } from '../../shared/types.ts';

const DEFAULT_QUICK_CODES = ['EGP', 'SDG', 'USD', 'SAR', 'AED', 'EUR', 'GBP', 'QAR', 'KWD'] as const;

export function CurrencyPicker({
  value,
  onChange,
  extraSuggestedCodes = [],
  helperText,
  addPlaceholder = 'Add any currency (e.g. TRY, OMR, CAD)…',
}: {
  value: CurrencyMode;
  onChange: (nextMode: CurrencyMode) => void;
  extraSuggestedCodes?: readonly string[];
  helperText?: string;
  addPlaceholder?: string;
}) {
  const listId = useId();
  const [customDraft, setCustomDraft] = useState('');
  const [customError, setCustomError] = useState('');

  const selected = useMemo(() => parseCurrencyMode(value, ['EGP']), [value]);

  const knownNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of WORLD_CURRENCIES) {
      m.set(c.code, c.nameEn);
    }
    return m;
  }, []);

  const visibleCodes = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const push = (raw: string) => {
      const code = cleanCurrencyCode(raw);
      if (!code || seen.has(code)) return;
      seen.add(code);
      list.push(code);
    };
    for (const c of selected) push(c);
    for (const c of extraSuggestedCodes) push(c);
    for (const c of DEFAULT_QUICK_CODES) push(c);
    return list;
  }, [selected, extraSuggestedCodes]);

  function toggleCode(code: string) {
    setCustomError('');
    if (selected.includes(code)) {
      if (selected.length <= 1) return; // Always keep at least one active currency
      onChange(serializeCurrencyMode(selected.filter((c) => c !== code)));
      return;
    }
    onChange(serializeCurrencyMode([...selected, code]));
  }

  function addCustomCurrency() {
    const raw = customDraft.trim();
    if (!raw) return;
    // Allow picking from datalist formatted like "SAR — Saudi Riyal" or typing raw code like "TRY"
    const dashSplit = raw.split(/\s+[—-]\s+/)[0]?.trim() || raw;
    const code = cleanCurrencyCode(dashSplit);
    if (!code) {
      setCustomError('Enter a valid currency code (e.g. USD, SAR, TRY, OMR).');
      return;
    }
    setCustomError('');
    if (!selected.includes(code)) {
      onChange(serializeCurrencyMode([...selected, code]));
    }
    setCustomDraft('');
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1.5">
        {visibleCodes.map((code) => {
          const isOn = selected.includes(code);
          const title = knownNameMap.get(code) ?? code;
          return (
            <button
              key={code}
              type="button"
              title={title}
              onClick={() => toggleCode(code)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                isOn
                  ? 'border-ink bg-ink text-white shadow-sm'
                  : 'border-stone-200 bg-stone-50 text-stone-700 hover:border-stone-400'
              }`}
            >
              {code}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          list={listId}
          maxLength={32}
          value={customDraft}
          onChange={(e) => {
            setCustomDraft(e.target.value);
            if (customError) setCustomError('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addCustomCurrency();
            }
          }}
          placeholder={addPlaceholder}
          className="field-input h-9 flex-1 text-xs"
        />
        <datalist id={listId}>
          {WORLD_CURRENCIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code} — {c.nameEn} ({c.nameAr})
            </option>
          ))}
        </datalist>
        <button
          type="button"
          onClick={addCustomCurrency}
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 text-xs font-semibold text-ink hover:bg-stone-50"
        >
          <Plus size={13} /> Add
        </button>
      </div>

      {customError && <p className="text-[11px] font-medium text-rose-700">{customError}</p>}
      {helperText && <p className="text-[11px] text-stone-500">{helperText}</p>}
    </div>
  );
}
