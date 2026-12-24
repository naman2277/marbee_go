import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContentTemplate,
  fetchContentTemplateById,
  normalizeTemplateStatus,
  saveContentTemplate,
  webPushTemplateContent,
  type ContentTemplateSettings,
  type MarbeeContentTemplate,
  type TemplateContent,
  type TemplateStatus,
} from '@/lib/content-templates';
import { publishBlockers } from '@/lib/template-checks';

export type TemplateSaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

type Draft = { name: string; content: TemplateContent; settings: ContentTemplateSettings };
type Change = Partial<Draft>;
type Kept = { base: MarbeeContentTemplate; draft: Draft };

const AUTOSAVE_MS = 1500;
const RETRY_MS = 8000;

/** Changes that survive reloading the page: in this browser tab only, and only for the same person. */
const reloadKey = (userId: string, id: string) => `marbee.unsaved-template.${userId}.${id}`;
export function keepForReload(store: Pick<Storage, 'setItem'>, userId: string, kept: Kept): void {
  try { store.setItem(reloadKey(userId, kept.base.id), JSON.stringify(kept)); } catch { /* no room: the browser has already asked before leaving */ }
}
export function takeAfterReload(store: Pick<Storage, 'getItem' | 'removeItem'>, userId: string, id: string): Kept | undefined {
  try {
    const raw = store.getItem(reloadKey(userId, id));
    store.removeItem(reloadKey(userId, id));
    const kept = raw ? (JSON.parse(raw) as Kept) : undefined;
    return kept?.base?.id === id && kept.draft?.content ? kept : undefined;
  } catch {
    return undefined;
  }
}

/** Changes left behind by the browser's Back button. In memory only: closing the tab asks first. */
const leftUnsaved = new Map<string, Kept>();

const CANCELLED = 'The content was changed, so the approval was cancelled. The template is back in review and needs a new approval note.';
const NOTE_REMOVED = 'Saved. The content was changed, so the old approval note was removed. The template stays published.';

const blockersOf = (t: MarbeeContentTemplate, d: Draft) => publishBlockers(t.channel, t.channel === 'web_push' ? webPushTemplateContent(d) : d.content);

const draftOf = (t: MarbeeContentTemplate): Draft => ({ name: t.name, content: t.content, settings: t.settings ?? {} });

/**
 * One open template: the edits, and saving them one at a time.
 * Drafts save by themselves. A published template is live, so its changes wait for the Save button.
 */
export function useTemplateDraft(
  id: string | undefined,
  scope: { tenantId: string; environment: string; canEdit: boolean; userId?: string },
) {
  const { tenantId, environment, canEdit, userId = '' } = scope;
  const queryClient = useQueryClient();
  const [template, setTemplate] = useState<MarbeeContentTemplate | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saveState, setSaveState] = useState<TemplateSaveState>('saved');
  const [message, setMessage] = useState<string | null>(null);
  /** Publishing was refused: the reasons stay until they are fixed or closed, whatever is saved in between. */
  const [refused, setRefused] = useState(false);
  const [theirs, setTheirs] = useState<MarbeeContentTemplate | null>(null);
  /** Changes when the content is replaced from outside, so the studio starts again with it. */
  const [version, setVersion] = useState(0);

  // The latest values, readable from timers and from saves that are still running.
  const live = useRef({ template, draft, dirty: false, conflict: false, mounted: true, canEdit });
  live.current.canEdit = canEdit;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const { data: loaded, isLoading, error, refetch } = useQuery({
    queryKey: ['content-template', id],
    queryFn: () => fetchContentTemplateById(id!),
    enabled: Boolean(id),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const open = useCallback((t: MarbeeContentTemplate, d: Draft, dirty: boolean) => {
    Object.assign(live.current, { template: t, draft: d, dirty, conflict: false });
    setTemplate(t);
    setDraft(d);
    setTheirs(null);
    setSaveState(dirty ? 'dirty' : 'saved');
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    if (!loaded || live.current.template?.id === loaded.id) return;
    const reloaded = canEdit ? takeAfterReload(sessionStorage, userId, loaded.id) : undefined;
    const kept = leftUnsaved.get(loaded.id) ?? reloaded;
    leftUnsaved.delete(loaded.id);
    if (kept) {
      open(kept.base, kept.draft, true);
      setMessage('Your unsaved changes from before are still here.');
      schedule();
    } else open(loaded, draftOf(loaded), false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, open]);

  const save = useCallback(
    (opts: { status?: TemplateStatus; change?: Change } = {}): Promise<boolean> => {
      if (timer.current) clearTimeout(timer.current);
      if (opts.change && live.current.draft) {
        live.current.draft = { ...live.current.draft, ...opts.change };
        live.current.dirty = true;
        setDraft(live.current.draft);
      }
      const run = async (): Promise<boolean> => {
        const { template: base, draft: d } = live.current;
        if (!base || !d) return false;
        if (!live.current.canEdit) {
          setMessage('Your role can view templates, not change them.');
          return false;
        }
        if (live.current.conflict) return false;
        const current = normalizeTemplateStatus(base.status);
        const status = opts.status && opts.status !== current ? opts.status : undefined;
        if (!live.current.dirty && !status) return true;
        if ((opts.status ?? current) === 'published') {
          if (blockersOf(base, d).length) {
            setSaveState(live.current.dirty ? 'dirty' : 'saved');
            if (live.current.dirty) schedule();  // the draft itself is still saved
            setMessage(null);
            setRefused(true);
            return false;
          }
          setRefused(false);
        }
        setSaveState('saving');
        live.current.dirty = false;
        const result = await saveContentTemplate(base, { ...d, status });
        if (result.ok) {
          live.current.template = result.template;
          if (!live.current.dirty) takeAfterReload(sessionStorage, userId, base.id); // saved: no old copy may come back
          setTemplate(result.template);
          const notice = result.approvalCancelled ? (normalizeTemplateStatus(result.template.status) === 'published' ? NOTE_REMOVED : CANCELLED) : null;
          setMessage((m) =>
            result.removed.length
              ? `Saved without unsafe code (${result.removed.join(', ')}). Emails cannot run it, and it could harm people who open the template.`
              : notice ?? (m === CANCELLED && !status ? m : null),  // stays while the person types on
          );
          setSaveState(live.current.dirty ? 'dirty' : 'saved');
          void queryClient.invalidateQueries({ queryKey: ['content-templates'] });
          if (live.current.dirty) schedule();
          return true;
        }
        live.current.dirty = true;
        // The studio was closed while this was saving: keep the changes for when it opens again.
        if (!live.current.mounted) leftUnsaved.set(base.id, { base, draft: live.current.draft ?? d });
        if (result.reason === 'conflict') {
          live.current.conflict = true;
          setTheirs(result.theirs);
          setSaveState('conflict');
        } else {
          setSaveState('error');
          setMessage(`Not saved. ${result.message}`);
          if (result.reason === 'error') schedule(RETRY_MS);
        }
        return false;
      };
      const next = queue.current.then(run, run);
      queue.current = next;
      return next;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [queryClient, userId],
  );

  const schedule = (ms = AUTOSAVE_MS) => {
    if (timer.current) clearTimeout(timer.current);
    if (!live.current.mounted || normalizeTemplateStatus(live.current.template?.status) === 'published') return;
    timer.current = setTimeout(() => {
      if (live.current.dirty) void save();
    }, ms);
  };

  const change = useCallback((c: Change) => {
    if (!live.current.draft || !live.current.canEdit) return;
    live.current.draft = { ...live.current.draft, ...c };
    live.current.dirty = true;
    setDraft(live.current.draft);
    if (live.current.conflict) return;
    setSaveState((s) => (s === 'saving' ? s : 'dirty'));
    schedule();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const state = live.current;
    state.mounted = true;
    const ask = (e: BeforeUnloadEvent) => {
      if (state.dirty) e.preventDefault();
    };
    const keep = () => {
      if (state.dirty && state.canEdit && state.template && state.draft) keepForReload(sessionStorage, userId, { base: state.template, draft: state.draft });
    };
    const online = () => {
      if (state.dirty && !state.conflict && normalizeTemplateStatus(state.template?.status) !== 'published') void save();
    };
    window.addEventListener('beforeunload', ask);
    window.addEventListener('pagehide', keep);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('beforeunload', ask);
      window.removeEventListener('pagehide', keep);
      window.removeEventListener('online', online);
      if (timer.current) clearTimeout(timer.current);
      state.mounted = false;
      if (!state.dirty || !state.template || !state.draft || !state.canEdit) return;
      const kept = { base: state.template, draft: state.draft };
      leftUnsaved.set(kept.base.id, kept);
      if (!state.conflict && normalizeTemplateStatus(state.template.status) !== 'published') {
        void save().then((ok) => {
          if (ok && leftUnsaved.get(kept.base.id) === kept) leftUnsaved.delete(kept.base.id);
        });
      }
    };
  }, [save, userId]);

  /** Leave on purpose without the changes. */
  const discard = useCallback(() => {
    live.current.dirty = false;
    if (timer.current) clearTimeout(timer.current);
    if (id) takeAfterReload(sessionStorage, userId, id);
  }, [id, userId]);

  const resolveConflict = useCallback(
    async (choice: 'theirs' | 'mine' | 'copy'): Promise<{ copyId?: string }> => {
      const { template: base, draft: d } = live.current;
      const other = theirs;
      if (!base || !d || !other) return {};
      if (choice === 'theirs') {
        open(other, draftOf(other), false);
        setMessage(null);
        return {};
      }
      if (choice === 'mine') {
        live.current.template = other;
        live.current.conflict = false;
        live.current.dirty = true;
        setTemplate(other);
        setTheirs(null);
        await save();
        return {};
      }
      const res = await createContentTemplate(tenantId, environment, `${d.name} (my version)`, base.channel, {
        content: d.content,
        settings: d.settings,
      });
      if (!res.template) {
        setMessage(`The copy was not saved. ${res.error ?? ''}`.trim());
        return {};
      }
      discard();
      void queryClient.invalidateQueries({ queryKey: ['content-templates'] });
      return { copyId: res.template.id };
    },
    [discard, environment, open, queryClient, save, tenantId, theirs],
  );

  // Opened from a link of another workspace or environment the person also belongs to.
  const elsewhere = Boolean(loaded && (loaded.tenant_id !== tenantId || loaded.environment !== environment));

  const problems = refused && template && draft ? blockersOf(template, draft) : [];
  const fixed = refused && problems.length === 0;
  useEffect(() => { if (fixed) setRefused(false); }, [fixed]);

  return {
    template: elsewhere ? null : template,
    draft,
    isLoading: isLoading || Boolean(loaded && !elsewhere && !template),
    loadError: error as Error | null,
    reload: refetch,
    version,
    saveState,
    message,
    clearMessage: useCallback(() => setMessage(null), []),
    /** Why publishing was refused, always about the text as it is now. */
    problems,
    clearProblems: useCallback(() => setRefused(false), []),
    theirs,
    change,
    save,
    discard,
    resolveConflict,
    hasUnsaved: () => live.current.dirty,
  };
}
