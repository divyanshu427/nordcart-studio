import type { Block, BlockType, BlockData } from '@nordcart/shared';
import { BLOCK_DEFAULTS } from '@nordcart/shared';

export interface EditorState {
  campaignId: string;
  name: string;
  blocks: Block[];
  selectedBlockId: string | null;
  isDirty: boolean;
  version: number;
  status: 'draft' | 'published' | 'new';
}

export type EditorAction =
  | { type: 'LOAD'; payload: { campaignId: string; name: string; blocks: Block[]; version: number; status: EditorState['status'] } }
  | { type: 'ADD_BLOCK'; blockType: BlockType }
  | { type: 'REMOVE_BLOCK'; blockId: string }
  | { type: 'MOVE_BLOCK'; fromIndex: number; toIndex: number }
  | { type: 'UPDATE_BLOCK_DATA'; blockId: string; data: Partial<BlockData> }
  | { type: 'SELECT_BLOCK'; blockId: string | null }
  | { type: 'SET_NAME'; name: string }
  | { type: 'MARK_SAVED'; version: number }
  | { type: 'MARK_PUBLISHED'; version: number };

export const initialEditorState: EditorState = {
  campaignId: '',
  name: '',
  blocks: [],
  selectedBlockId: null,
  isDirty: false,
  version: 0,
  status: 'new',
};

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'LOAD':
      return {
        ...state,
        campaignId: action.payload.campaignId,
        name: action.payload.name,
        blocks: action.payload.blocks,
        version: action.payload.version,
        status: action.payload.status,
        selectedBlockId: null,
        isDirty: false,
      };

    case 'ADD_BLOCK': {
      const newBlock: Block = {
        id: crypto.randomUUID(),
        type: action.blockType,
        data: structuredClone(BLOCK_DEFAULTS[action.blockType]),
      };
      return {
        ...state,
        blocks: [...state.blocks, newBlock],
        selectedBlockId: newBlock.id,
        isDirty: true,
      };
    }

    case 'REMOVE_BLOCK': {
      const next = state.blocks.filter((b) => b.id !== action.blockId);
      return {
        ...state,
        blocks: next,
        selectedBlockId: state.selectedBlockId === action.blockId ? null : state.selectedBlockId,
        isDirty: true,
      };
    }

    case 'MOVE_BLOCK': {
      const blocks = [...state.blocks];
      const [moved] = blocks.splice(action.fromIndex, 1);
      blocks.splice(action.toIndex, 0, moved);
      return { ...state, blocks, isDirty: true };
    }

    case 'UPDATE_BLOCK_DATA': {
      const blocks = state.blocks.map((b) =>
        b.id === action.blockId ? { ...b, data: { ...b.data, ...action.data } } : b,
      );
      return { ...state, blocks, isDirty: true };
    }

    case 'SELECT_BLOCK':
      return { ...state, selectedBlockId: action.blockId };

    case 'SET_NAME':
      return { ...state, name: action.name, isDirty: true };

    case 'MARK_SAVED':
      return { ...state, isDirty: false, status: 'draft', version: action.version };

    case 'MARK_PUBLISHED':
      return { ...state, isDirty: false, status: 'published', version: action.version };

    default:
      return state;
  }
}
