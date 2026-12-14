cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.2.0"
  sha256 arm:   "04d185d99d60faa0631529850993b1e6e88e3505713daecd6408d4a671d0e4eb",
         intel: "8d0f97f78c4863ef0a8a12fe5a217f950e24e163ec8b8e4388269a306a14bc45"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Monitor coding agents and review requests from a Mac side panel"
  homepage "https://github.com/ohadbachner/agent-crew"

  auto_updates true

  app "Agent Crew.app"
end
