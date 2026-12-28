cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.2"
  sha256 arm:   "c86c861777b052ca18a1bbeecadf6e272d6d40770ed88c2cbec742ae52ed7743",
         intel: "8f65cb94cf744f8e400223f3dafe42694f1c79cd0d99accca9e59b539c217395"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
