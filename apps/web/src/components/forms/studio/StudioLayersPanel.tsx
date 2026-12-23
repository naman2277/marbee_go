import { useState } from 'react';
import { ArrowDown, ArrowUp, Copy, GripVertical, Split, Trash2 } from 'lucide-react';
import type { FormField } from '@/lib/forms';
import { FIELD_META } from './field-meta';

type Props = { fields: FormField[]; selectedId: string | null; onSelect: (id: string) => void; onReorder: (from: string, to: string) => void; onMove: (id: string, dir: -1 | 1) => void; onDuplicate: (id: string) => void; onRemove: (id: string) => void };
const small = 'rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-800 disabled:opacity-30';

export function StudioLayersPanel({ fields, selectedId, onSelect, onReorder, onMove, onDuplicate, onRemove }: Props) {
  const [drag, setDrag] = useState<string | null>(null), [over, setOver] = useState<string | null>(null);
  if (!fields.length) return <p className="py-8 text-center text-xs text-slate-500">No fields yet. Add one from “Fields”.</p>;
  return (
    <ul className="space-y-1">
      {fields.map((f, i) => {
        const { icon: Icon, label } = FIELD_META[f.field_type] ?? FIELD_META.text, on = f.id === selectedId, name = f.label || label;
        return (
          <li key={f.id} draggable onDragStart={() => setDrag(f.id)} onDragOver={(e) => { e.preventDefault(); setOver(f.id); }} onDrop={() => { if (drag && drag !== f.id) onReorder(drag, f.id); setDrag(null); setOver(null); }} onDragEnd={() => { setDrag(null); setOver(null); }}
            className={`rounded-lg border text-xs ${on ? 'border-brand-300 bg-brand-50' : over === f.id && drag !== f.id ? 'border-brand-300 bg-white' : 'border-transparent hover:bg-white'} ${drag === f.id ? 'opacity-40' : ''}`}>
            <div className="flex items-center gap-1.5 px-1.5">
              <GripVertical className="h-3.5 w-3.5 shrink-0 cursor-grab text-slate-400" aria-hidden />
              <button type="button" onClick={() => onSelect(f.id)} aria-current={on || undefined} className="flex min-w-0 flex-1 items-center gap-1.5 py-2 text-left font-medium text-slate-800">
                <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden /><span className="truncate" title={name}>{name}</span>{f.required && <span className="text-red-600" title="Required">*</span>}
                {f.condition?.field && <Split className="h-3 w-3 shrink-0 text-slate-500" aria-label="Has a rule" />}
              </button>
            </div>
            {on && (
              <div className="flex justify-end gap-0.5 px-1.5 pb-1.5">
                <button type="button" className={small} disabled={i === 0} onClick={() => onMove(f.id, -1)} aria-label={`Move ${name} up`}><ArrowUp className="h-3.5 w-3.5" /></button>
                <button type="button" className={small} disabled={i === fields.length - 1} onClick={() => onMove(f.id, 1)} aria-label={`Move ${name} down`}><ArrowDown className="h-3.5 w-3.5" /></button>
                <button type="button" className={small} onClick={() => onDuplicate(f.id)} aria-label={`Copy ${name}`}><Copy className="h-3.5 w-3.5" /></button>
                <button type="button" className={`${small} hover:text-red-700`} onClick={() => onRemove(f.id)} aria-label={`Delete ${name}`}><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
