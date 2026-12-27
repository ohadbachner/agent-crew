type FirstCrewGuideProps = {
  paired: boolean;
  linked: boolean;
  devin: boolean;
};

export function FirstCrewGuide({ paired, linked, devin }: FirstCrewGuideProps) {
  return (
    <details className="rm-customize">
      <summary>First steps</summary>
      <div className="rm-customize-body">
        {paired && (
          <p>Paste each invite into its Codex or Claude Code chat. Choose <strong>New task</strong> and review requests in the crew.</p>
        )}
        {linked && (
          <p>For linked apps, choose <strong>New task</strong> to assign work. Enable automatic pickup where available. For replies, turn on chat and open <strong>Chat listeners</strong>.</p>
        )}
        {!paired && !linked && (
          <p>Chat only. Paste the invitation into a fresh chat in this project.</p>
        )}
        {linked && devin && (
          <p>Once Devin is ready, try <code>/work @devin Calculate 42 × 19</code>. Check the recipient before sending.</p>
        )}
      </div>
    </details>
  );
}
