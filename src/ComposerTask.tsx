export type ComposerTaskProps = {
  recipient?: string;
  hasDraft: boolean;
  disabled: boolean;
  onReview: () => void;
  eligible: boolean;
};

export function ComposerTask({
  recipient,
  hasDraft,
  disabled,
  onReview,
  eligible,
}: ComposerTaskProps) {
  if (!eligible) {
    return null;
  }

  const target = recipient?.trim();
  const action = hasDraft ? "Preview task" : "New task";
  const label = target ? `${action} for ${target}` : `${action} · choose agents`;
  const title = "Review the task and recipients before sending.";

  function handleClick() {
    if (disabled) {
      return;
    }
    onReview();
  }

  return (
    <button
      type="button"
      className="personal-link rm-task-link"
      disabled={disabled}
      title={title}
      onClick={handleClick}
    >
      {label}
    </button>
  );
}
