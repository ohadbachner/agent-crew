cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.5"
  sha256 arm:   "4fa2759fd2057b09444b40725a0efe7d5093e4c3c952575b77be66ae8654f70a",
         intel: "b1c7c504a3a96c035b28fcf57e38dca857e7d2bc0b045a95f855cc9ea71d384d"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
