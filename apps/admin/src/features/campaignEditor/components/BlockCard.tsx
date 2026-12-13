import { memo } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Trash2 } from 'lucide-react';
import type { Block } from '@nordcart/shared';
import { BLOCK_META } from '@nordcart/shared';
import { useEditor } from '../context/EditorContext';
import { blockRegistry } from '../../../blocks/registry';

interface Props {
  block: Block;
  isSelected: boolean;
}

export const BlockCard = memo(function BlockCard({ block, isSelected }: Props) {
  const { dispatch } = useEditor();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const meta = BLOCK_META[block.type];
  const entry = blockRegistry[block.type];
  const Renderer = entry?.Renderer;

  return (
    <div
      ref={setNodeRef}
      style={style}
      onClick={() => dispatch({ type: 'SELECT_BLOCK', blockId: block.id })}
      className={`group relative rounded-xl bg-white border-2 transition-all cursor-pointer
        ${isSelected ? 'border-blue-500 ring-2 ring-blue-100' : 'border-gray-200 hover:border-gray-300'}`}
    >
      {/* Block header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-100">
        <button
          {...attributes}
          {...listeners}
          className="cursor-grab text-gray-300 hover:text-gray-500 active:cursor-grabbing"
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <span className="text-xs font-medium text-gray-500 uppercase tracking-wider">
          {meta.label}
        </span>
        <div className="flex-1" />
        <button
          onClick={(e) => {
            e.stopPropagation();
            dispatch({ type: 'REMOVE_BLOCK', blockId: block.id });
          }}
          className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-red-500 transition-all"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      {/* Block preview renderer */}
      <div className="p-3 overflow-hidden">
        {Renderer ? (
          <Renderer data={block.data as never} />
        ) : (
          <div className="text-xs text-gray-400 py-4 text-center">No preview available</div>
        )}
      </div>
    </div>
  );
});
