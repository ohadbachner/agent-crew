cask "agent-crew" do
  arch arm: "aarch64", intel: "x64"

  version "0.4.0"
  sha256 arm:   "ccca15512b6964826b875286fbfee10f8f031cb6f9810d820483167015586ad9",
         intel: "955e5292d500d4da9f92d3dbaf080d157c9f8b49c01b2cb1e52d59ea868398d2"

  url "https://github.com/ohadbachner/agent-crew/releases/download/v#{version}/Agent.Crew_#{version}_#{arch}.dmg"
  name "Agent Crew"
  desc "Run coding agents together and see what each one is doing"
  homepage "https://agentcrew.space/"

  auto_updates true

  app "Agent Crew.app"
end
