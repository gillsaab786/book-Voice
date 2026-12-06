// Swaps expo-live-activity's widget view for BookVoice's glass design (plugins/live-activity/LiveActivityWidget.swift).
// Runs as a "finalized" mod, after expo-live-activity has copied its own files into ios/LiveActivity.
const fs = require('fs');
const path = require('path');
const { withFinalizedMod } = require('@expo/config-plugins');

module.exports = function withGlassLiveActivity(config) {
  return withFinalizedMod(config, [
    'ios',
    async (cfg) => {
      const target = path.join(cfg.modRequest.platformProjectRoot, 'LiveActivity', 'LiveActivityWidget.swift');
      const source = path.join(cfg.modRequest.projectRoot, 'plugins', 'live-activity', 'LiveActivityWidget.swift');
      if (fs.existsSync(path.dirname(target)) && fs.existsSync(source)) fs.copyFileSync(source, target);
      return cfg;
    },
  ]);
};
