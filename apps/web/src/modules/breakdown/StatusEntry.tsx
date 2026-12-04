import { setPreference, usePreference } from '../../core/modules/preferences.js';
import { Tags } from 'lucide-react';
export default function Status() {
  const on = usePreference('breakdown.mode');
  return on ? <button className="item" onClick={() => setPreference('breakdown.mode', false)} data-tooltip="Select words in the script to tag them. Click to turn off."><Tags size={12} /> Breakdown mode · turn off</button> : null;
}
