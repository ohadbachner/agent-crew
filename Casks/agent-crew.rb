cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.3"
  sha256 arm:   "733180d553711fd5bf5e70bcb0e7d0c6d45c02ad24245b691a0dcfcca8881c61",
         intel: "2258231d0e99055b8ef5dd0aed36342422779ac7121a203db435a4f5dfa8dc47"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
