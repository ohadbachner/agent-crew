cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.3.0"
  sha256 arm:   "1e642e5f0633142f8da5ec145d381319eae493bc3f16ffa466901d763e833288",
         intel: "5751a25b40d85e82eb0081f0adc5cb7560ef3196288dd2acb343299e0d548fe0"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Monitor coding agents and review requests from a Mac side panel"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
