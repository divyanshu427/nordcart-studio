import { Image, Tag, Grid3X3 } from 'lucide-react';
import type { BlockType } from '@nordcart/shared';
import { BLOCK_META } from '@nordcart/shared';
import { useEditor } from '../context/EditorContext';

const BLOCK_ICONS: Record<BlockType, typeof Image> = {
  hero: Image,
  coupon: Tag,
  productGrid: Grid3X3,
};

export function BlockPalette() {
  const { dispatch } = useEditor();

  return (
    <div className="w-56 border-r border-gray-200 bg-white p-4 overflow-y-auto flex-shrink-0">
      <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">
        Add Block
      </h3>
      <div className="space-y-2">
        {(Object.keys(BLOCK_META) as BlockType[]).map((type) => {
          const Icon = BLOCK_ICONS[type];
          const meta = BLOCK_META[type];
          return (
            <button
              key={type}
              onClick={() => dispatch({ type: 'ADD_BLOCK', blockType: type })}
              className="flex items-start gap-3 w-full rounded-lg border border-gray-200 p-3
                hover:border-blue-300 hover:bg-blue-50/50 transition-colors text-left"
            >
              <Icon className="h-5 w-5 text-gray-500 mt-0.5 flex-shrink-0" />
              <div>
                <div className="text-sm font-medium text-gray-800">{meta.label}</div>
                <div className="text-xs text-gray-400 mt-0.5">{meta.description}</div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
