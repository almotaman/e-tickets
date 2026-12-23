export type AiProviderId = 'claude' | 'chatgpt' | 'gemini';

export interface AiConnectStep {
  title: string;
  detail: string;
}

export interface AiConnectTarget {
  id: AiProviderId;
  name: string;
  tagline: string;
  href: string;
  openButtonLabel: string;
  steps: [AiConnectStep, AiConnectStep, AiConnectStep];
  samplePrompts: string[];
}

/**
 * Generates clean 3-step manual connection instructions for Claude, ChatGPT, and Gemini.
 * Zero developer jargon — store owners pick an AI tab and follow Steps 1 -> 2 -> 3.
 */
export function buildAiConnectTargets(mcpUrl: string, storeName: string): AiConnectTarget[] {
  const cleanUrl = mcpUrl.trim();
  const displayStore = storeName.trim() || 'My Store';
  const connectorName = `Zahya — ${displayStore}`;
  const claudeHref =
    `https://claude.ai/settings/connectors?modal=add-custom-connector` +
    `&connectorName=${encodeURIComponent(connectorName)}` +
    `&connectorUrl=${encodeURIComponent(cleanUrl)}`;

  const samplePrompts = [
    'Show my upcoming bookings and any pending receipts today',
    'Check the deposit receipt photo on my latest booking',
  ];

  return [
    {
      id: 'claude',
      name: 'Claude',
      tagline: 'Link auto-fills when you open',
      href: claudeHref,
      openButtonLabel: 'Open Claude',
      steps: [
        {
          title: 'Copy your Zahya link',
          detail: 'Tap "Copy Link" below so it stays ready on your clipboard.',
        },
        {
          title: 'Open Claude & click Add',
          detail:
            'Tap "Open Claude". Your store link opens ready to add — if asked, click "Add custom connector", paste the link, and save.',
        },
        {
          title: 'Sign in & ask Claude',
          detail:
            'Sign in with your Zahya account when Claude asks for permission, then try a message in chat.',
        },
      ],
      samplePrompts,
    },
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      tagline: 'Paste inside Settings → Apps',
      href: 'https://chatgpt.com/#settings/Apps',
      openButtonLabel: 'Open ChatGPT',
      steps: [
        {
          title: 'Copy your Zahya link',
          detail: 'Tap "Copy Link" below so your personal store link is copied.',
        },
        {
          title: 'Open ChatGPT Apps & paste',
          detail:
            'Tap "Open ChatGPT". Turn on Developer mode in Settings → Apps if hidden, click "Create app", name it Zahya, and paste your link.',
        },
        {
          title: 'Sign in & ask ChatGPT',
          detail:
            'Sign in with your Zahya account when prompted, then pick the Zahya app in any chat.',
        },
      ],
      samplePrompts,
    },
    {
      id: 'gemini',
      name: 'Gemini',
      tagline: 'Add inside Connected Apps',
      href: 'https://gemini.google.com/apps',
      openButtonLabel: 'Open Gemini',
      steps: [
        {
          title: 'Copy your Zahya link',
          detail: 'Tap "Copy Link" below to copy your personal store link.',
        },
        {
          title: 'Open Gemini & paste',
          detail:
            'Tap "Open Gemini", open "Connected Apps" → "Add custom app", name it Zahya, paste your link, and save.',
        },
        {
          title: 'Sign in & ask Gemini',
          detail:
            'Approve your Zahya account once, then manage bookings and verify receipts directly from Gemini.',
        },
      ],
      samplePrompts,
    },
  ];
}
