import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Save, Rocket } from 'lucide-react';
import { useEditor } from '../context/EditorContext';
import { useSaveDraft, usePublishCampaign } from '../../../api/campaigns';
import { useToast } from '../../../components/ui/Toast';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';

export function TopBar() {
  const navigate = useNavigate();
  const { state, dispatch } = useEditor();
  const saveDraft = useSaveDraft(state.campaignId);
  const publish = usePublishCampaign(state.campaignId);
  const { toast } = useToast();

  const handleSave = async () => {
    try {
      const result = await saveDraft.mutateAsync({
        name: state.name,
        configJson: { blocks: state.blocks },
      });
      dispatch({ type: 'MARK_SAVED', version: (result as { version: number }).version });
      toast('success', 'Draft saved');
    } catch {
      toast('error', 'Failed to save draft');
    }
  };

  const handlePublish = async () => {
    // Save draft first, then publish
    try {
      await saveDraft.mutateAsync({
        name: state.name,
        configJson: { blocks: state.blocks },
      });
      const result = await publish.mutateAsync();
      dispatch({ type: 'MARK_PUBLISHED', version: (result as { version: number }).version });
      toast('success', 'Campaign published!');
    } catch {
      toast('error', 'Failed to publish');
    }
  };

  const statusColor = state.status === 'published' ? 'green' : state.status === 'draft' ? 'gray' : 'blue';

  return (
    <div className="flex items-center justify-between border-b border-gray-200 bg-white px-4 py-2.5 shadow-sm">
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate('/')}
          className="rounded-md p-1.5 text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>

        <input
          value={state.name}
          onChange={(e) => dispatch({ type: 'SET_NAME', name: e.target.value })}
          className="text-lg font-semibold bg-transparent border-none outline-none focus:ring-0 max-w-xs"
          placeholder="Campaign name"
        />

        <Badge color={statusColor}>{state.status}</Badge>
        {state.isDirty && <span className="text-xs text-amber-600 font-medium">Unsaved</span>}
      </div>

      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          onClick={handleSave}
          disabled={!state.isDirty || saveDraft.isPending}
        >
          <Save className="h-4 w-4" />
          {saveDraft.isPending ? 'Saving...' : 'Save Draft'}
        </Button>
        <Button onClick={handlePublish} disabled={publish.isPending || state.blocks.length === 0}>
          <Rocket className="h-4 w-4" />
          {publish.isPending ? 'Publishing...' : 'Publish'}
        </Button>
      </div>
    </div>
  );
}
