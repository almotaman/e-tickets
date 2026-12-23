import {
  CalendarDays,
  Check,
  Heart,
  ImagePlus,
  Monitor,
  Palette,
  QrCode,
  RotateCcw,
  Save,
  Smartphone,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_SITE_CONFIG, SITE_CONFIG_FIELD_LABELS } from '../../shared/siteConfig.ts';
import type { SiteConfig } from '../../shared/types.ts';
import { optimizeImageForUpload } from '../lib/optimizeImage.ts';
import { broadcastSiteConfigChange, writeCachedSiteConfig } from '../lib/siteConfigClient.ts';

type EditorSection = 'brand' | 'hero' | 'directory';

export function SuperadminSiteEditor({
  initialConfig,
  apiFetch,
  onPublished,
  onError,
}: {
  initialConfig: SiteConfig;
  apiFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onPublished: (config: SiteConfig) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<SiteConfig>(initialConfig);
  const [openSection, setOpenSection] = useState<EditorSection>('brand');
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const changedKeys = useMemo(
    () =>
      (Object.keys(DEFAULT_SITE_CONFIG) as Array<keyof SiteConfig>).filter(
        (key) => draft[key] !== initialConfig[key],
      ),
    [draft, initialConfig],
  );
  const hasChanges = changedKeys.length > 0;

  useEffect(() => {
    if (!hasChanges) {
      setDraft(initialConfig);
    }
  }, [hasChanges, initialConfig]);

  function setField<K extends keyof SiteConfig>(key: K, value: SiteConfig[K]) {
    setDraft((cur) => ({ ...cur, [key]: value }));
  }

  async function uploadLogo(rawFile: File) {
    setUploadingLogo(true);
    onError('');
    try {
      const file = await optimizeImageForUpload(rawFile);
      const fd = new FormData();
      fd.set('file', file, file.name);
      const res = await apiFetch('/api/superadmin/media', { method: 'POST', body: fd });
      const data = (await res.json().catch(() => ({}))) as { imageUrl?: string; error?: string };
      if (!res.ok || !data.imageUrl) throw new Error(data.error || 'Logo upload failed.');
      setField('brandLogoUrl', data.imageUrl);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Logo upload failed.');
    } finally {
      setUploadingLogo(false);
    }
  }

  async function publishChanges() {
    if (saving) return;
    setSaving(true);
    onError('');
    try {
      const res = await apiFetch('/api/superadmin/site-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: draft }),
      });
      const data = (await res.json().catch(() => ({}))) as { config?: SiteConfig; error?: string };
      if (!res.ok || !data.config) throw new Error(data.error || 'Could not save site changes.');
      writeCachedSiteConfig(data.config);
      broadcastSiteConfigChange();
      setConfirmOpen(false);
      await onPublished(data.config);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Publish failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4">
      {/* Top Wix-Style Publish Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4 sm:px-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-2xl font-medium">Website Brand &amp; Copy Editor</h2>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                hasChanges
                  ? 'border border-amber-200 bg-amber-50 text-amber-900'
                  : 'border border-emerald-200 bg-emerald-50 text-emerald-800'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${hasChanges ? 'bg-amber-500' : 'bg-emerald-600'}`}
              />
              {hasChanges ? `${changedKeys.length} unsaved edit${changedKeys.length === 1 ? '' : 's'}` : 'Live & Published'}
            </span>
          </div>
          <p className="mt-1 text-xs text-stone-600">
            Edit logo, brand colors, and homepage copy on the left — inspect the live preview on the right, then click Save &amp; Confirm.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50 p-1">
            <button
              type="button"
              onClick={() => setPreviewDevice('desktop')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                previewDevice === 'desktop' ? 'bg-white text-ink shadow-sm' : 'text-stone-500'
              }`}
            >
              <Monitor size={13} /> Desktop
            </button>
            <button
              type="button"
              onClick={() => setPreviewDevice('mobile')}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                previewDevice === 'mobile' ? 'bg-white text-ink shadow-sm' : 'text-stone-500'
              }`}
            >
              <Smartphone size={13} /> Mobile
            </button>
          </div>

          <button
            type="button"
            onClick={() => setDraft({ ...DEFAULT_SITE_CONFIG })}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-stone-200 px-3 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <RotateCcw size={13} /> Defaults
          </button>

          {hasChanges && (
            <button
              type="button"
              onClick={() => setDraft(initialConfig)}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-stone-200 px-3 text-xs font-medium text-stone-600 hover:bg-stone-50"
            >
              Discard
            </button>
          )}

          <button
            type="button"
            disabled={!hasChanges || uploadingLogo}
            onClick={() => setConfirmOpen(true)}
            className="primary-button min-h-9 bg-ink px-4 py-2 text-xs"
          >
            <Save size={14} /> Save &amp; Confirm
          </button>
        </div>
      </div>

      {/* Split Editor + Live Preview */}
      <div className="grid gap-5 lg:grid-cols-[410px_minmax(0,1fr)] lg:items-start">
        {/* LEFT: Editable Form Controls */}
        <div className="space-y-3">
          {/* Section 1: Brand & Logo */}
          <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
            <button
              type="button"
              onClick={() => setOpenSection('brand')}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left hover:bg-stone-50"
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Palette size={15} className="text-stone-500" />
                1. Brand Name, Logo &amp; Colors
              </span>
              <span className="text-[11px] font-medium text-stone-500">
                {openSection === 'brand' ? 'Open' : 'Edit'}
              </span>
            </button>

            {openSection === 'brand' && (
              <div className="space-y-3.5 border-t border-stone-100 p-4">
                <div>
                  <label className="field-label">Website Logo Image</label>
                  <div className="flex flex-wrap items-center gap-3">
                    {draft.brandLogoUrl ? (
                      <img
                        src={draft.brandLogoUrl}
                        alt={draft.brandName}
                        className="h-12 w-12 shrink-0 rounded-xl border border-stone-200 object-cover"
                      />
                    ) : (
                      <div
                        className="grid h-12 w-12 shrink-0 place-items-center rounded-xl font-display text-lg font-medium text-white"
                        style={{ backgroundColor: draft.accentColor }}
                      >
                        {draft.brandName.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2 text-xs font-semibold text-ink hover:bg-stone-100">
                      <ImagePlus size={14} />
                      <span>{uploadingLogo ? 'Uploading…' : 'Upload Logo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void uploadLogo(file);
                        }}
                      />
                    </label>
                    {draft.brandLogoUrl && (
                      <button
                        type="button"
                        onClick={() => setField('brandLogoUrl', '')}
                        className="inline-flex items-center gap-1 rounded-xl border border-rose-200 px-2.5 py-2 text-xs text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 size={12} /> Clear
                      </button>
                    )}
                  </div>
                  <input
                    value={draft.brandLogoUrl}
                    onChange={(e) => setField('brandLogoUrl', e.target.value)}
                    placeholder="Or paste logo image URL…"
                    className="field-input mt-2 text-xs"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="field-label">Brand Name</label>
                    <input
                      maxLength={50}
                      value={draft.brandName}
                      onChange={(e) => setField('brandName', e.target.value)}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label">Brand Accent Color</label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={draft.accentColor}
                        onChange={(e) => setField('accentColor', e.target.value)}
                        className="h-10 w-12 cursor-pointer rounded-lg border border-stone-200 bg-white p-1"
                      />
                      <span className="font-mono text-xs text-stone-600">{draft.accentColor}</span>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="field-label">Browser Tab Title</label>
                  <input
                    maxLength={110}
                    value={draft.browserTitle}
                    onChange={(e) => setField('browserTitle', e.target.value)}
                    className="field-input"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Section 2: Hero Section */}
          <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
            <button
              type="button"
              onClick={() => setOpenSection('hero')}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left hover:bg-stone-50"
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Sparkles size={15} className="text-stone-500" />
                2. Hero Headline &amp; Buttons
              </span>
              <span className="text-[11px] font-medium text-stone-500">
                {openSection === 'hero' ? 'Open' : 'Edit'}
              </span>
            </button>

            {openSection === 'hero' && (
              <div className="space-y-3 border-t border-stone-100 p-4">
                <div>
                  <label className="field-label">Small Top Eyebrow</label>
                  <input
                    maxLength={80}
                    value={draft.heroEyebrow}
                    onChange={(e) => setField('heroEyebrow', e.target.value)}
                    className="field-input"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="field-label">Main Headline</label>
                    <input
                      maxLength={90}
                      value={draft.heroTitle}
                      onChange={(e) => setField('heroTitle', e.target.value)}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label">Italic Highlight</label>
                    <input
                      maxLength={90}
                      value={draft.heroHighlight}
                      onChange={(e) => setField('heroHighlight', e.target.value)}
                      className="field-input"
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label">Hero Description</label>
                  <textarea
                    rows={3}
                    maxLength={320}
                    value={draft.heroSubtitle}
                    onChange={(e) => setField('heroSubtitle', e.target.value)}
                    className="field-input resize-none text-xs"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="field-label">Primary Button Text</label>
                    <input
                      maxLength={40}
                      value={draft.heroPrimaryCta}
                      onChange={(e) => setField('heroPrimaryCta', e.target.value)}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label">Secondary Button Text</label>
                    <input
                      maxLength={40}
                      value={draft.heroSecondaryCta}
                      onChange={(e) => setField('heroSecondaryCta', e.target.value)}
                      className="field-input"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Section 3: Directory, Feature Cards & Footer */}
          <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white">
            <button
              type="button"
              onClick={() => setOpenSection('directory')}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left hover:bg-stone-50"
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-ink">
                <Type size={15} className="text-stone-500" />
                3. Directory, Highlights &amp; Footer
              </span>
              <span className="text-[11px] font-medium text-stone-500">
                {openSection === 'directory' ? 'Open' : 'Edit'}
              </span>
            </button>

            {openSection === 'directory' && (
              <div className="space-y-3 border-t border-stone-100 p-4">
                <div>
                  <label className="field-label">Header CTA Button</label>
                  <input
                    maxLength={40}
                    value={draft.headerCtaLabel}
                    onChange={(e) => setField('headerCtaLabel', e.target.value)}
                    className="field-input"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="field-label">Directory Eyebrow</label>
                    <input
                      maxLength={50}
                      value={draft.directoryEyebrow}
                      onChange={(e) => setField('directoryEyebrow', e.target.value)}
                      className="field-input"
                    />
                  </div>
                  <div>
                    <label className="field-label">Directory Heading</label>
                    <input
                      maxLength={90}
                      value={draft.directoryTitle}
                      onChange={(e) => setField('directoryTitle', e.target.value)}
                      className="field-input"
                    />
                  </div>
                </div>

                {(
                  [
                    ['Feature 1', 'feature1Title', 'feature1Desc'],
                    ['Feature 2', 'feature2Title', 'feature2Desc'],
                    ['Feature 3', 'feature3Title', 'feature3Desc'],
                  ] as const
                ).map(([label, titleKey, descKey]) => (
                  <div key={titleKey} className="space-y-2 rounded-xl border border-stone-200 bg-stone-50 p-3">
                    <label className="field-label mb-0">{label}</label>
                    <input
                      maxLength={70}
                      value={draft[titleKey]}
                      onChange={(e) => setField(titleKey, e.target.value)}
                      className="field-input"
                    />
                    <input
                      maxLength={200}
                      value={draft[descKey]}
                      onChange={(e) => setField(descKey, e.target.value)}
                      className="field-input text-xs"
                    />
                  </div>
                ))}

                <div>
                  <label className="field-label">Footer Text</label>
                  <input
                    maxLength={100}
                    value={draft.footerText}
                    onChange={(e) => setField('footerText', e.target.value)}
                    className="field-input"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Interactive Live Browser Preview */}
        <div className="rounded-2xl border border-stone-200 bg-stone-100/70 p-3 sm:p-4">
          <div
            className={`mx-auto overflow-hidden rounded-2xl border border-stone-200 bg-paper shadow-md transition-all ${
              previewDevice === 'mobile' ? 'max-w-[390px]' : 'w-full'
            }`}
          >
            {/* Browser chrome bar */}
            <div className="flex items-center justify-between gap-2 border-b border-stone-200 bg-white px-3.5 py-2 text-[11px] text-stone-500">
              <div className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-300" />
                <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-300" />
              </div>
              <span className="truncate rounded-md bg-stone-100 px-3 py-0.5 font-mono text-[10px] text-stone-600">
                www.zahya.tech — {draft.browserTitle}
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-wide text-stone-400">
                Preview
              </span>
            </div>

            {/* Simulated Public Homepage */}
            <div className="space-y-6 p-4 sm:p-6">
              {/* Clickable Brand Header */}
              <div
                onClick={() => setOpenSection('brand')}
                title="Click to edit brand & logo"
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border p-2.5 transition ${
                  openSection === 'brand'
                    ? 'border-[var(--accent)] bg-white ring-1 ring-[var(--accent)]'
                    : 'border-transparent hover:border-stone-300 hover:bg-white/70'
                }`}
                style={{ ['--accent' as string]: draft.accentColor }}
              >
                <div className="flex items-center gap-2">
                  {draft.brandLogoUrl ? (
                    <img
                      src={draft.brandLogoUrl}
                      alt={draft.brandName}
                      className="h-8 w-8 rounded-lg border border-stone-200 object-cover"
                    />
                  ) : null}
                  <span className="font-display text-lg font-medium text-ink">{draft.brandName}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-lg border border-stone-200 bg-white px-2 py-1 text-[10px] text-stone-600">
                    Sign in
                  </span>
                  <span
                    className="rounded-lg px-2.5 py-1 text-[10px] font-semibold text-white"
                    style={{ backgroundColor: draft.accentColor }}
                  >
                    {draft.headerCtaLabel}
                  </span>
                </div>
              </div>

              {/* Clickable Hero Preview */}
              <div
                onClick={() => setOpenSection('hero')}
                title="Click to edit hero headline & buttons"
                className={`cursor-pointer rounded-2xl border p-4 transition ${
                  openSection === 'hero'
                    ? 'border-[var(--accent)] bg-white ring-1 ring-[var(--accent)]'
                    : 'border-transparent hover:border-stone-300 hover:bg-white/70'
                }`}
                style={{ ['--accent' as string]: draft.accentColor }}
              >
                <p className="text-[11px] font-medium text-stone-500">{draft.heroEyebrow}</p>
                <h3
                  className={`mt-1.5 font-display font-medium leading-[1.06] text-ink ${
                    previewDevice === 'mobile' ? 'text-2xl' : 'text-3xl sm:text-4xl'
                  }`}
                >
                  {draft.heroTitle}{' '}
                  <em style={{ color: draft.accentColor }}>{draft.heroHighlight}</em>
                </h3>
                <p className="mt-2.5 max-w-lg text-xs leading-5 text-stone-600">
                  {draft.heroSubtitle}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <span
                    className="rounded-lg px-3.5 py-2 text-[11px] font-semibold text-white"
                    style={{ backgroundColor: draft.accentColor }}
                  >
                    {draft.heroPrimaryCta}
                  </span>
                  <span className="rounded-lg border border-stone-200 bg-white px-3.5 py-2 text-[11px] font-semibold text-ink">
                    {draft.heroSecondaryCta}
                  </span>
                </div>
              </div>

              {/* Clickable Directory & Highlight Cards Preview */}
              <div
                onClick={() => setOpenSection('directory')}
                title="Click to edit directory heading, highlights & footer"
                className={`cursor-pointer space-y-4 rounded-2xl border p-3 transition ${
                  openSection === 'directory'
                    ? 'border-[var(--accent)] bg-white ring-1 ring-[var(--accent)]'
                    : 'border-transparent hover:border-stone-300 hover:bg-white/70'
                }`}
                style={{ ['--accent' as string]: draft.accentColor }}
              >
                <div>
                  <p className="text-[10px] font-medium text-stone-500">{draft.directoryEyebrow}</p>
                  <p className="font-display text-lg font-medium text-ink">{draft.directoryTitle}</p>
                </div>

                <div
                  className={`grid gap-2.5 ${
                    previewDevice === 'mobile' ? 'grid-cols-1' : 'sm:grid-cols-3'
                  }`}
                >
                  <div className="rounded-xl border border-stone-200 bg-paper p-3">
                    <Heart size={14} className="text-stone-500" />
                    <p className="mt-2 font-display text-sm font-medium text-ink">{draft.feature1Title}</p>
                    <p className="mt-1 text-[11px] leading-4 text-stone-600">{draft.feature1Desc}</p>
                  </div>
                  <div className="rounded-xl border border-stone-200 bg-paper p-3">
                    <CalendarDays size={14} className="text-stone-500" />
                    <p className="mt-2 font-display text-sm font-medium text-ink">{draft.feature2Title}</p>
                    <p className="mt-1 text-[11px] leading-4 text-stone-600">{draft.feature2Desc}</p>
                  </div>
                  <div className="rounded-xl border border-stone-200 bg-paper p-3">
                    <QrCode size={14} className="text-stone-500" />
                    <p className="mt-2 font-display text-sm font-medium text-ink">{draft.feature3Title}</p>
                    <p className="mt-1 text-[11px] leading-4 text-stone-600">{draft.feature3Desc}</p>
                  </div>
                </div>

                <div className="border-t border-stone-200 pt-2.5 text-[11px] text-stone-500">
                  {draft.footerText}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Save & Confirm Modal */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={() => !saving && setConfirmOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
              <div>
                <h3 className="font-display text-2xl font-medium text-ink">Publish Site Changes?</h3>
                <p className="mt-0.5 text-xs text-stone-500">
                  Updates go live immediately on zahya.tech.
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              >
                <X size={16} />
              </button>
            </div>

            <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
              <p className="font-semibold text-stone-700">
                Updating {changedKeys.length} field{changedKeys.length === 1 ? '' : 's'}:
              </p>
              <ul className="space-y-1 text-stone-600">
                {changedKeys.map((k) => (
                  <li key={k} className="flex items-center gap-1.5">
                    <Check size={12} className="shrink-0 text-emerald-600" />
                    <span className="font-medium text-ink">{SITE_CONFIG_FIELD_LABELS[k]}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex gap-2 border-t border-stone-100 pt-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => void publishChanges()}
                className="primary-button flex-1 bg-ink"
              >
                {saving ? 'Publishing…' : 'Confirm & Publish Live'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmOpen(false)}
                className="rounded-[10px] border border-stone-200 px-4 text-sm font-medium hover:bg-stone-50"
              >
                Keep Editing
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
