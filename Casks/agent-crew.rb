cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.4"
  sha256 arm:   "d8e3cc2e809d54558c3a15cde6d153124dbb4da9782d2b32b358a0fcba9e3718",
         intel: "a4e8dc14ab680f4b1358df632566f7ac539de1c4707f30c7b76f4cee8d447160"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
