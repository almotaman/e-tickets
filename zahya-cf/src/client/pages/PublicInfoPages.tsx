import { ArrowLeft, Bot, CheckCircle2, FileText, ShieldCheck } from 'lucide-react';
import { ThemeButton } from '../components/ThemeButton.tsx';

function PublicPageShell({
  title,
  eyebrow,
  navigate,
  children,
}: {
  title: string;
  eyebrow: string;
  navigate: (to: string) => void;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen bg-paper text-ink pb-16">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
            className="inline-flex items-center gap-2 text-xs font-medium text-stone-600 hover:text-ink"
          >
            <ArrowLeft size={14} /> Zahya Home
          </a>
          <div className="flex items-center gap-2">
            <a
              href="/docs/ai"
              onClick={(e) => {
                e.preventDefault();
                navigate('/docs/ai');
              }}
              className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              AI Docs
            </a>
            <a
              href="/privacy"
              onClick={(e) => {
                e.preventDefault();
                navigate('/privacy');
              }}
              className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              Privacy
            </a>
            <ThemeButton />
          </div>
        </div>
      </header>

      <article className="mx-auto max-w-4xl px-4 pt-10 sm:px-8">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="mt-2 font-display text-4xl font-medium tracking-tight">{title}</h1>
        <div className="mt-6 space-y-6 rounded-2xl border border-stone-200 bg-white p-6 text-sm leading-7 text-stone-700 sm:p-8">
          {children}
        </div>
      </article>
    </main>
  );
}

export function PrivacyPolicyPage({ navigate }: { navigate: (to: string) => void }) {
  return (
    <PublicPageShell eyebrow="Legal & Data Protection" title="Zahya Privacy Policy" navigate={navigate}>
      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800">
        <ShieldCheck size={16} /> Effective Date: December 2026
      </div>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">1. Information We Collect</h2>
        <p>
          When customers reserve an appointment on a Zahya storefront, we collect only the booking information needed to fulfill the visit: client name, WhatsApp phone number, requested service(s), selected date/time slot, optional visit address (for home visits), optional notes, and optional deposit transfer screenshot. Signed-in customers may optionally link bookings to their Clerk account to access order history and QR check-in passes at <code>/my-bookings</code>.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">2. Store Owners &amp; AI Assistant Connections (MCP OAuth)</h2>
        <p>
          Business owners authenticate via Clerk OAuth 2.1 (with PKCE). When a store owner authorizes an AI assistant (such as Claude, ChatGPT, or Gemini) to connect to Zahya&apos;s Remote MCP endpoint (<code>/mcp</code>), the assistant receives an audience-scoped OAuth Bearer token restricted exclusively to the store owned by that authenticated Clerk user. Store owners can revoke AI client grants at any time from their Clerk profile or AI app settings.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">3. Data Storage &amp; Deletion</h2>
        <p>
          Booking records and uploaded media are stored in Zahya&apos;s Cloudflare D1 database strictly for studio scheduling and client pass verification. Zahya does not sell personal data or deposit screenshots to third-party advertisers. Contact your studio directly or email platform support via your store owner dashboard to request booking record removal.
        </p>
      </section>
    </PublicPageShell>
  );
}

export function TermsPage({ navigate }: { navigate: (to: string) => void }) {
  return (
    <PublicPageShell eyebrow="Terms of Service" title="Zahya Terms of Service" navigate={navigate}>
      <div className="flex items-center gap-2 text-xs font-semibold text-stone-700">
        <FileText size={16} /> Updated: December 2026
      </div>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">1. Service Scope</h2>
        <p>
          Zahya provides online storefront booking, slot scheduling, check-in QR pass verification, and authenticated AI management tools for independent studios and service providers. Each store operates independently and sets its own pricing, deposit rules, working hours, and cancellation policies.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">2. Deposits &amp; Verification</h2>
        <p>
          Optional transfer receipts uploaded by customers are reviewed manually or via assistant tools controlled solely by the destination studio owner. Zahya does not custody client funds.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">3. AI Assistant Actions</h2>
        <p>
          Store owners connecting third-party AI assistants via OAuth 2.1 are responsible for confirming destructive actions (such as cancelling or completing appointments) before approving tool prompts inside their AI client.
        </p>
      </section>
    </PublicPageShell>
  );
}

export function AiDocsPage({ navigate }: { navigate: (to: string) => void }) {
  const origin = window.location.origin;
  const mcpUrl = `${origin}/mcp`;

  return (
    <PublicPageShell eyebrow="Model Context Protocol (MCP)" title="Zahya AI Assistant Documentation" navigate={navigate}>
      <div className="flex items-center gap-2 text-xs font-semibold text-ink">
        <Bot size={16} /> Streamable HTTP Remote MCP + Clerk OAuth 2.1 (PKCE)
      </div>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">Endpoint &amp; Discovery</h2>
        <ul className="list-disc space-y-1 ps-5 text-xs sm:text-sm">
          <li><strong>MCP Server URL:</strong> <code>{mcpUrl}</code></li>
          <li><strong>Protected Resource Metadata:</strong> <code>{origin}/.well-known/oauth-protected-resource/mcp</code></li>
          <li><strong>Authorization Server:</strong> Clerk OAuth 2.1 with PKCE (S256) and resource audience validation</li>
        </ul>
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">Available Tools (10)</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            ['get_store_overview', 'Read studio profile, hours, payment handles & active counts'],
            ['list_bookings', 'Filter active, pending, confirmed, completed, or cancelled bookings'],
            ['get_booking_details', 'Inspect booking pricing, receipt URL & QR pass'],
            ['validate_booking_receipt', 'Fetch & validate transfer receipt photos with AI vision & deposit checks'],
            ['update_booking_status', 'Confirm receipt, reject, check in, complete, or cancel booking'],
            ['redeem_checkin_qr', 'Verify & mark a client check-in QR pass as used'],
            ['get_available_slots', 'List free appointment times in Cairo timezone'],
            ['list_services', 'List active and paused studio services'],
            ['upsert_service', 'Create or edit a service, duration, price, and deposit'],
            ['update_store_settings', 'Update studio hours, working days & payment handles'],
          ].map(([name, desc]) => (
            <div key={name} className="rounded-xl border border-stone-200 bg-stone-50 p-3">
              <p className="font-mono text-xs font-semibold text-ink">{name}</p>
              <p className="mt-1 text-xs text-stone-600">{desc}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-xl font-medium text-ink">Quick Reviewer &amp; Owner Setup</h2>
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs text-emerald-950">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-700" />
          <span>
            1) Create or sign into a Clerk store owner account at <button type="button" onClick={() => navigate('/signup')} className="font-semibold underline">/signup</button>. 2) Add <code>{mcpUrl}</code> as a remote MCP connector in Claude, ChatGPT, or Gemini. 3) Sign in with your Clerk store owner credentials and grant access. Only bookings and services belonging to your store are accessible.
          </span>
        </div>
      </section>
    </PublicPageShell>
  );
}
