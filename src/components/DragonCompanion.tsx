import type { Stufe } from '@pruefung/core';
import { DRAGONS } from '../lib/dragons';

export type DragonMood = 'idle' | 'walk' | 'celebrate' | 'locked';

interface Props {
  stufe: Stufe;
  size?: number;
  mood?: DragonMood;
  facing?: 'left' | 'right';
  className?: string;
}

/**
 * Animated living dragon companion rendered from the user's exact dragon artwork.
 * Applies careful contrast haloing so the White Dragon stays crisp against snow.
 */
export function DragonCompanion({
  stufe,
  size = 64,
  mood = 'idle',
  facing = 'right',
  className = '',
}: Props) {
  const dragon = DRAGONS[stufe];
  const isLight = stufe === 'A2';

  return (
    <div
      className={`dk-companion dk-companion--${mood} dk-companion--${stufe.toLowerCase()} ${className}`}
      style={
        {
          width: size,
          height: size,
          '--dragon-glow': dragon.glowHex,
          '--flip': facing === 'left' ? -1 : 1,
        } as React.CSSProperties
      }
      aria-hidden="true"
    >
      <div className="dk-companion__shadow" />
      <img
        src={dragon.portrait}
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        className={`dk-companion__img ${isLight ? 'dk-companion__img--contrast' : ''}`}
      />
      <span className="dk-companion__blink" />
    </div>
  );
}
