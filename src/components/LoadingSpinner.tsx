export function LoadingSpinner() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="fixed inset-0 bg-white/80 dark:bg-gray-900/80 backdrop-blur-sm z-50 flex items-center justify-center"
    >
      <span className="sr-only">Loading…</span>
      <div
        aria-hidden="true"
        className="w-16 h-16 rounded-full border-4 border-current border-t-transparent text-(--portal-control-focus) animate-spin"
      />
    </div>
  );
}
