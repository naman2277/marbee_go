import { useState } from 'react';
import { Search } from 'lucide-react';
import type { FormFieldType } from '@/lib/forms';
import { FIELD_GROUPS, FIELD_META, FIELD_TYPES } from './field-meta';

export function StudioFieldLibrary({ onAdd }: { onAdd: (type: FormFieldType) => void }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const found = FIELD_TYPES.filter((t) => !q || FIELD_META[t].label.toLowerCase().includes(q) || t.includes(q));
  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden />
        <input type="search" aria-label="Search field types" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20" />
      </div>
      {found.length === 0 && <p className="py-6 text-center text-xs text-slate-500">No field type with this name.</p>}
      {FIELD_GROUPS.map((group) => {
        const items = found.filter((t) => FIELD_META[t].group === group);
        return items.length > 0 && (
          <div key={group}>
            <p className="mb-2 text-xs font-semibold text-slate-500">{group}</p>
            <div className="grid grid-cols-2 gap-1.5">
              {items.map((type) => {
                const { icon: Icon, label } = FIELD_META[type];
                return (
                  <button key={type} type="button" onClick={() => onAdd(type)} title={`Add ${label}`} className="flex min-h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-xs font-medium text-slate-700 hover:border-brand-300 hover:text-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                    <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden /><span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
