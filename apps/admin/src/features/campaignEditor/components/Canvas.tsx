import { useCallback } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useEditor } from '../context/EditorContext';
import { BlockCard } from './BlockCard';
import { LayoutDashboard } from 'lucide-react';

export function Canvas() {
  const { state, dispatch } = useEditor();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const fromIndex = state.blocks.findIndex((b) => b.id === active.id);
      const toIndex = state.blocks.findIndex((b) => b.id === over.id);
      if (fromIndex !== -1 && toIndex !== -1) {
        dispatch({ type: 'MOVE_BLOCK', fromIndex, toIndex });
      }
    },
    [state.blocks, dispatch],
  );

  if (state.blocks.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <LayoutDashboard className="mx-auto h-12 w-12 text-gray-300" />
          <p className="mt-3 text-sm text-gray-500">No blocks yet</p>
          <p className="text-xs text-gray-400 mt-1">Add blocks from the palette on the left</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-gray-50 p-6">
      <div className="mx-auto max-w-3xl space-y-3">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={state.blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
            {state.blocks.map((block) => (
              <BlockCard
                key={block.id}
                block={block}
                isSelected={state.selectedBlockId === block.id}
              />
            ))}
          </SortableContext>
        </DndContext>
      </div>
    </div>
  );
}
