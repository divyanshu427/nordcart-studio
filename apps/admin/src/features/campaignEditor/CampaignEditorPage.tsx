import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useCampaignVersions } from '../../api/campaigns';
import { EditorProvider, useEditor } from './context/EditorContext';
import { TopBar } from './components/TopBar';
import { BlockPalette } from './components/BlockPalette';
import { Canvas } from './components/Canvas';
import { Inspector } from './components/Inspector';
import { ToastProvider } from '../../components/ui/Toast';

function EditorInner() {
  const { campaignId } = useParams<{ campaignId: string }>();
  const { data: versions, isLoading } = useCampaignVersions(campaignId ?? '');
  const { state, dispatch } = useEditor();

  useEffect(() => {
    if (!versions || versions.length === 0 || !campaignId) return;
    if (state.campaignId === campaignId && !isLoading) return;

    // Load the latest draft, or fall back to latest version
    const draft = versions.find((v) => v.status === 'draft');
    const latest = draft ?? versions[0];

    dispatch({
      type: 'LOAD',
      payload: {
        campaignId,
        name: latest.name ?? 'Untitled Campaign',
        blocks: latest.configJson?.blocks ?? [],
        version: latest.version,
        status: latest.status,
      },
    });
  }, [versions, campaignId, dispatch, isLoading, state.campaignId]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen text-gray-500">
        Loading editor...
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col overflow-hidden">
      <TopBar />
      <div className="flex flex-1 overflow-hidden">
        <BlockPalette />
        <Canvas />
        <Inspector />
      </div>
    </div>
  );
}

export function CampaignEditorPage() {
  return (
    <ToastProvider>
      <EditorProvider>
        <EditorInner />
      </EditorProvider>
    </ToastProvider>
  );
}
