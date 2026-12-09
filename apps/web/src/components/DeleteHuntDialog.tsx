import { AlertTriangle, Loader2, Trash2 } from 'lucide-react';
import { Button, Dialog } from './ui';

export function DeleteHuntDialog({
  open,
  onClose,
  huntTitle,
  isDeleting = false,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  huntTitle: string;
  isDeleting?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={isDeleting ? () => {} : onClose}
      title="Delete hunt permanently?"
      description="This action cannot be undone."
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] p-3 text-xs leading-relaxed text-[var(--color-danger)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            You are about to permanently delete{' '}
            <strong className="font-semibold text-[var(--color-ink)]">
              &ldquo;{huntTitle}&rdquo;
            </strong>
            . All tracked targets, discovered offers, price history, and learned
            rules for this hunt will be removed, and any active scan will be
            stopped immediately.
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={isDeleting}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            variant="danger"
            data-testid="confirm-delete-hunt-btn"
            disabled={isDeleting}
            onClick={onConfirm}
          >
            {isDeleting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Deleting…</span>
              </>
            ) : (
              <>
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete Hunt</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
