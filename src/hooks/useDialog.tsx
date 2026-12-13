import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

type DialogTone = "default" | "danger";

type ConfirmDialogOptions = {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: DialogTone;
};

type AlertDialogOptions = {
  title?: string;
  message: string;
  confirmLabel?: string;
  tone?: DialogTone;
};

type DialogRequest = {
  kind: "alert" | "confirm";
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: DialogTone;
  resolve: (value: boolean) => void;
};

type DialogContextValue = {
  confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
  alert: (options: AlertDialogOptions) => Promise<void>;
};

const DialogContext = createContext<DialogContextValue | null>(null);

export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [queue, setQueue] = useState<DialogRequest[]>([]);
  const activeDialog = queue[0];

  const enqueueDialog = useCallback((request: DialogRequest) => {
    setQueue(current => [...current, request]);
  }, []);

  const closeDialog = useCallback((confirmed: boolean) => {
    if (!activeDialog) return;
    activeDialog.resolve(confirmed);
    setQueue(current => current.filter(request => request !== activeDialog));
  }, [activeDialog]);

  const confirm = useCallback(
    (options: ConfirmDialogOptions) =>
      new Promise<boolean>((resolve) => {
        enqueueDialog({
          kind: "confirm",
          title: options.title ?? "Please confirm",
          message: options.message,
          confirmLabel: options.confirmLabel ?? "Confirm",
          cancelLabel: options.cancelLabel ?? "Cancel",
          tone: options.tone ?? "default",
          resolve
        });
      }),
    [enqueueDialog]
  );

  const alert = useCallback(
    (options: AlertDialogOptions) =>
      new Promise<void>((resolve) => {
        enqueueDialog({
          kind: "alert",
          title: options.title ?? "Notice",
          message: options.message,
          confirmLabel: options.confirmLabel ?? "OK",
          cancelLabel: "Cancel",
          tone: options.tone ?? "default",
          resolve: () => resolve()
        });
      }),
    [enqueueDialog]
  );

  const value = useMemo(
    () => ({
      confirm,
      alert
    }),
    [alert, confirm]
  );

  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!activeDialog || !dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [activeDialog]);

  return (
    <DialogContext.Provider value={value}>
      {children}
      {activeDialog ? (
        <dialog className="gd-dialog" ref={dialogRef} aria-labelledby="dialog-title" aria-describedby="dialog-message"
          onCancel={event => { event.preventDefault(); closeDialog(activeDialog.kind === "alert"); }}>
          <div className={`create-wizard-modal app-dialog app-dialog-${activeDialog.tone}`}>
            <div className="create-wizard-modal-header">
              <h3 id="dialog-title">{activeDialog.title}</h3>
              {activeDialog.kind === "confirm" ? (
                <button
                  type="button"
                  aria-label="Close"
                  className="secondary-button"
                  onClick={() => closeDialog(false)}
                >
                  ×
                </button>
              ) : null}
            </div>
            <p className="app-dialog-copy" id="dialog-message">{activeDialog.message}</p>
            <div className="app-dialog-actions">
              {activeDialog.kind === "confirm" ? (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => closeDialog(false)}
                >
                  {activeDialog.cancelLabel}
                </button>
              ) : null}
              <button
                type="button"
                className={`primary-button${activeDialog.tone === "danger" ? " app-dialog-danger" : ""}`}
                onClick={() => closeDialog(true)}
              >
                {activeDialog.confirmLabel}
              </button>
            </div>
          </div>
        </dialog>
      ) : null}
    </DialogContext.Provider>
  );
}

export function useDialog() {
  const context = useContext(DialogContext);
  if (!context) {
    throw new Error("useDialog must be used within DialogProvider.");
  }
  return context;
}
