// Solid channel icons: the New campaign popup, the Who card and the Channel column of the Broadcast list.
import { channelLabel } from '@/lib/content-templates';
import type { CampaignChannel } from '@/lib/broadcast-drafts';

export type IconChannel = CampaignChannel | 'app_push' | 'in_app';

const ICONS: Record<IconChannel, { color: string; box: string; paths: string[] }> = {
  web_push: {
    color: 'text-indigo-600', box: '0 0 20 20',
    paths: ['M10 2a6 6 0 0 0-6 6c0 1.887-.454 3.665-1.257 5.234a.75.75 0 0 0 .515 1.076 32.91 32.91 0 0 0 3.256.508 3.5 3.5 0 0 0 6.972 0 32.903 32.903 0 0 0 3.256-.508.75.75 0 0 0 .515-1.076A11.448 11.448 0 0 1 16 8a6 6 0 0 0-6-6ZM8.05 14.943a33.54 33.54 0 0 0 3.9 0 2 2 0 0 1-3.9 0Z'],
  },
  email: {
    color: 'text-sky-600', box: '0 0 20 20',
    paths: [
      'M3 4a2 2 0 0 0-2 2v1.161l8.441 4.221a1.25 1.25 0 0 0 1.118 0L19 7.162V6a2 2 0 0 0-2-2H3Z',
      'm19 8.839-7.77 3.885a2.75 2.75 0 0 1-2.46 0L1 8.839V14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.839Z',
    ],
  },
  whatsapp: {
    color: 'text-green-600', box: '0 0 24 24',
    paths: ['M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z'],
  },
  // Speech bubble with three dots.
  sms: {
    color: 'text-amber-600', box: '0 0 20 20',
    paths: ['M4 2.5h12a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5H9.5L5.6 17.6A.8.8 0 0 1 4.3 17v-2.5H4A2.5 2.5 0 0 1 1.5 12V5A2.5 2.5 0 0 1 4 2.5ZM6.2 7.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm3.8 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm3.8 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z'],
  },
  // Rich card: picture area, then two lines of text.
  rcs: {
    color: 'text-violet-600', box: '0 0 20 20',
    paths: ['M4 2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm.75 2.5a.75.75 0 0 0-.75.75v4c0 .414.336.75.75.75h10.5a.75.75 0 0 0 .75-.75v-4a.75.75 0 0 0-.75-.75H4.75Zm0 7.25a.75.75 0 0 0 0 1.5h10.5a.75.75 0 0 0 0-1.5H4.75Zm0 2.75a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-6.5Z'],
  },
  // Phone with a screen.
  app_push: {
    color: 'text-slate-400', box: '0 0 20 20',
    paths: ['M7 1.5h6A2.5 2.5 0 0 1 15.5 4v12a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 16V4A2.5 2.5 0 0 1 7 1.5ZM10 14.6a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Z'],
  },
  // App window with a title bar.
  in_app: {
    color: 'text-slate-400', box: '0 0 20 20',
    paths: ['M4 3h12a2 2 0 0 1 2 2v1.5H2V5a2 2 0 0 1 2-2Z', 'M2 8h16v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8Z'],
  },
};

/** Decorative: always shown next to the channel's name. */
export function ChannelIcon({ channel, className = 'h-4 w-4' }: { channel: IconChannel; className?: string }) {
  const icon = ICONS[channel];
  return (
    <svg viewBox={icon.box} fill="currentColor" aria-hidden="true" className={`shrink-0 ${icon.color} ${className}`}>
      {icon.paths.map((d) => <path key={d} d={d} fillRule="evenodd" clipRule="evenodd" />)}
    </svg>
  );
}

export function ChannelBadge({ channel }: { channel: CampaignChannel }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-slate-700">
      <ChannelIcon channel={channel} />
      {channelLabel(channel)}
    </span>
  );
}
