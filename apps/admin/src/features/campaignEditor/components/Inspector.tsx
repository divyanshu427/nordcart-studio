import { useEditor } from '../context/EditorContext';
import { blockRegistry } from '../../../blocks/registry';
import { BLOCK_META } from '@nordcart/shared';
import { Settings2 } from 'lucide-react';

export function Inspector() {
  const { state } = useEditor();
  const selectedBlock = state.blocks.find((b) => b.id === state.selectedBlockId);

  if (!selectedBlock) {
    return (
      <div className="w-80 border-l border-gray-200 bg-white flex items-center justify-center flex-shrink-0">
        <div className="text-center px-6">
          <Settings2 className="mx-auto h-8 w-8 text-gray-300" />
          <p className="mt-2 text-sm text-gray-500">Select a block to edit its properties</p>
        </div>
      </div>
    );
  }

  const entry = blockRegistry[selectedBlock.type];
  const InspectorComponent = entry?.Inspector;
  const meta = BLOCK_META[selectedBlock.type];

  return (
    <div className="w-80 border-l border-gray-200 bg-white overflow-y-auto flex-shrink-0">
      <div className="px-4 py-3 border-b border-gray-100">
        <h3 className="text-sm font-semibold text-gray-900">{meta.label}</h3>
        <p className="text-xs text-gray-400 mt-0.5">Edit block properties</p>
      </div>
      <div className="p-4">
        {InspectorComponent ? (
          <InspectorComponent blockId={selectedBlock.id} data={selectedBlock.data as never} />
        ) : (
          <p className="text-xs text-gray-400">No inspector available for this block type</p>
        )}
      </div>
    </div>
  );
}
