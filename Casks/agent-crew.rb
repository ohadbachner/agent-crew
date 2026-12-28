cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.1"
  sha256 arm:   "8a67a55827061e441e33c04af645f98bf19ba8417720aa8ec9e69f1616965f4b",
         intel: "91aba20dfab439ef1a790d00cce9c63c04f25838fb863d35450b163682a93999"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
