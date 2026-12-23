import { FormCanvas } from '@/components/forms/FormCanvas';
import { FormPreview } from '@/components/forms/FormPreview';
import type { FormSchemaMapping, MarbeeForm } from '@/lib/forms';
import type { Device } from './StudioTopBar';

type Props = {
  form: MarbeeForm; selectedFieldId: string | null; onSelectField: (id: string | null) => void;
  onRemoveField?: (id: string) => void; onMoveField?: (id: string, dir: -1 | 1) => void; onDuplicateField?: (id: string) => void; onReorderField?: (from: string, to: string) => void;
  mapping: FormSchemaMapping; device: Device; zoom: number; previewing: boolean;
};
const WIDTH: Record<Device, number> = { desktop: 1100, tablet: 768, mobile: 375 };

export function StudioCanvas({ form, device, zoom, previewing, ...rest }: Props) {
  return (
    <div className="min-w-0 flex-1 overflow-auto bg-slate-100 p-3 sm:p-6">
      {/* A container of the device's width, so half-width fields fall together as they do on that screen. */}
      <div data-device={device} className="mx-auto w-full transition-all" style={{ maxWidth: WIDTH[device], zoom: zoom / 100 }}>
        {previewing ? (
          <>
            <p className="mx-auto mb-3 max-w-2xl rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">Fill it in as a visitor would. Every rule is checked; nothing is saved or sent.</p>
            <div className="mx-auto max-w-2xl"><FormPreview key={form.settings.build_mode} form={form} preview embedded /></div>
          </>
        ) : <FormCanvas form={form} mode={rest.onRemoveField ? 'edit' : 'preview'} {...rest} />}
      </div>
    </div>
  );
}
