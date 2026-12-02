import React from 'react';
import { CalendarX2 } from 'lucide-react';

/**
 * Shown while the wall's calendar has stopped updating
 * (utils/wall/wallCalendarHealth.ts), so old times never pass for current
 * ones. The wall is already retrying on its own; a tap says since when.
 */
const WallCalendarChip: React.FC<{ onTap: () => void }> = ({ onTap }) => (
  <button type="button" className="sndchip calchip" onClick={onTap}>
    <CalendarX2 className="wi" size="1em" aria-hidden="true" />
    Calendar not updating
  </button>
);

export default WallCalendarChip;
