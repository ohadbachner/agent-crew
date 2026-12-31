cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.6"
  sha256 arm:   "bf0ec1b6e001bf7c220db9ede8129eae3352a3089b3a893db48fc27b523a3056",
         intel: "89a8f8b53a3fadaa82dfa0ed4670ffcc68a87299c23c73b575d516596ae662e1"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
