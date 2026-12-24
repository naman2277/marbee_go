import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, Eye, X } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { EmailTemplateStudio } from '@/components/content-templates/EmailTemplateStudio';
import { ChannelStudio } from '@/components/content-templates/channel-studio/ChannelStudio';
import { useTemplateDraft } from '@/components/content-templates/useTemplateDraft';
import {
  getCustomerTesterProfiles,
  createTesterProfileContext,
  DEFAULT_CUSTOMER_TESTERS,
} from '@/lib/customer-testers';
import { normalizeTemplateStatus, type ContentTemplateSettings, type EmailContent, type TemplateStatus } from '@/lib/content-templates';
import { PERMISSIONS } from '@/lib/permissions';
import { notPublishedText } from '@/lib/template-checks';
import { formatSchemaDate } from '@/lib/schema-stats';
import { useAuth } from '@/contexts/AuthContext';

const LIST = '/content/templates';

export function TemplateDetailPage() {
  const { id } = useParams<{ id: string }>();
  // A new id is a new studio, with nothing carried over.
  return <TemplateDetail key={id} id={id} />;
}

function TemplateDetail({ id }: { id: string | undefined }) {
  const { tenantId, environment, hasPermission, accessLoading, access, user } = useAuth();
  const navigate = useNavigate();
  const canEdit = hasPermission(PERMISSIONS.CONTENT_MANAGE);
  const studio = useTemplateDraft(id, { tenantId, environment, canEdit, userId: user?.id });
  const { template, draft, saveState, message, theirs, problems } = studio;
  const [askLeave, setAskLeave] = useState(false);
  const [resolving, setResolving] = useState(false);
  // Only the first load waits for the role: refreshing it later must not close an open studio.
  // "Not loading" is also true for a moment before the role is asked for, so no role yet means: wait a little.
  const [roleKnown, setRoleKnown] = useState(false);
  const hasRole = access.isAdmin || access.roleSlug !== null || access.permissions.length > 0;
  useEffect(() => {
    if (roleKnown || accessLoading) return;
    const timer = setTimeout(() => setRoleKnown(true), hasRole ? 0 : 600);
    return () => clearTimeout(timer);
  }, [roleKnown, accessLoading, hasRole]);

  const sample = useMemo(
    () => createTesterProfileContext(getCustomerTesterProfiles(tenantId)[0] ?? DEFAULT_CUSTOMER_TESTERS[0]),
    [tenantId],
  );

  if (studio.isLoading || !roleKnown) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-white">
        <p className="text-sm font-medium text-slate-500 animate-pulse">Loading template studio…</p>
      </div>
    );
  }

  if (studio.loadError || !template || !draft) {
    return (
      <EmptyState
        title={studio.loadError ? 'Could not open the template' : 'Template not found'}
        description={
          studio.loadError
            ? 'The server did not answer. Check your connection and try again.'
            : 'It was deleted, or it belongs to another workspace or environment.'
        }
        action={
          <div className="flex justify-center gap-2">
            {studio.loadError && <Button onClick={() => void studio.reload()}>Try again</Button>}
            <Link to={LIST}>
              <Button variant="secondary">Back to Templates</Button>
            </Link>
          </div>
        }
      />
    );
  }

  const status = normalizeTemplateStatus(template.status);

  /** The approval that goes with the status change; the server replaces who and when with its own (SQL 232). */
  const approved = (note?: string): { settings?: ContentTemplateSettings } =>
    note ? { settings: { ...draft.settings, approval: { note, by: user?.id, by_name: (user?.user_metadata?.full_name as string | undefined) || user?.email, at: new Date().toISOString() } } } : {};

  const leave = async () => {
    if (!canEdit || !studio.hasUnsaved()) return navigate(LIST);
    // Drafts are saved on the way out; a published template is only changed on purpose.
    if (status !== 'published' && (await studio.save())) return navigate(LIST);
    setAskLeave(true);
  };

  const resolve = async (choice: 'theirs' | 'mine' | 'copy') => {
    setResolving(true);
    const { copyId } = await studio.resolveConflict(choice);
    setResolving(false);
    if (copyId) navigate(`${LIST}/${copyId}`, { replace: true });
  };

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-white">
      {!canEdit && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <Eye className="h-3.5 w-3.5 shrink-0" />
          View only. Your role cannot change templates; a workspace admin can give you “Manage content”.
        </div>
      )}
      {message && (
        <div
          role="alert"
          className={`flex shrink-0 items-start gap-2 border-b px-4 py-2 text-xs ${
            saveState === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{message}</span>
          {saveState === 'error' && (
            <button type="button" onClick={() => void studio.save()} className="font-semibold underline">
              Try again
            </button>
          )}
          <button type="button" onClick={studio.clearMessage} aria-label="Close message" className="rounded p-0.5 hover:bg-black/5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {problems.length > 0 && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-700">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{notPublishedText(problems)}</span>
          <button type="button" onClick={studio.clearProblems} aria-label="Close the reasons" className="rounded p-0.5 hover:bg-black/5">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1">
        {template.channel === 'email' ? (
          <EmailTemplateStudio
            key={studio.version}
            templateId={id}
            content={draft.content as EmailContent}
            status={status}
            onChange={(content) => studio.change({ content })}
            settings={draft.settings}
            onChangeSettings={(settings) => studio.change({ settings })}
            approval={template.settings?.approval}
            personalizationSample={sample}
            templateName={draft.name}
            onRename={(name) => studio.change({ name })}
            createdDate={formatSchemaDate(template.created_at)}
            onSave={(content, next, note) =>
              studio.save({ status: next as TemplateStatus | undefined, change: { ...(content && { content }), ...approved(note) } })
            }
            onBack={() => void leave()}
            saveState={saveState}
            readOnly={!canEdit}
          />
        ) : (
          <ChannelStudio
            key={studio.version}
            template={template}
            content={draft.content}
            settings={draft.settings}
            onChangeContent={(content) => studio.change({ content })}
            onChangeSettings={(settings) => studio.change({ settings })}
            onSave={(next, note) => studio.save({ status: next, ...(note ? { change: approved(note) } : {}) })}
            onBack={() => void leave()}
            saveState={saveState}
            readOnly={!canEdit}
            personalizationSample={sample}
          />
        )}
      </div>

      {askLeave && (
        <ConfirmDialog
          open
          title="Leave without saving?"
          message={
            status === 'published'
              ? 'This template is published and your changes are not saved. If you leave now, they are lost and the live version stays as it was.'
              : 'Your last changes could not be saved. If you leave now, they are lost.'
          }
          confirmLabel="Leave without saving"
          saveLabel="Save and leave"
          onSave={() => {
            setAskLeave(false);
            // When it cannot be saved, the page stays open and says why.
            void studio.save().then((ok) => { if (ok) navigate(LIST); });
          }}
          onConfirm={() => {
            studio.discard();
            navigate(LIST);
          }}
          onCancel={() => setAskLeave(false)}
        />
      )}

      {theirs && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
          <div role="alertdialog" aria-modal="true" aria-labelledby="conflict-title" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 id="conflict-title" className="text-lg font-bold text-slate-900">Someone else saved this template</h3>
            <p className="mt-2 text-sm text-slate-600">
              It was changed at {new Date(theirs.updated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} while
              you were editing. Nothing of yours or theirs is lost yet. Choose what to keep.
            </p>
            <div className="mt-6 space-y-2">
              <Button className="w-full" disabled={resolving} onClick={() => void resolve('copy')}>
                Save mine as a separate copy
              </Button>
              <Button variant="secondary" className="w-full" disabled={resolving} onClick={() => void resolve('theirs')}>
                Open their version and drop my changes
              </Button>
              <Button variant="secondary" className="w-full" disabled={resolving} onClick={() => void resolve('mine')}>
                Replace theirs with mine
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
