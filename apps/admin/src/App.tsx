import { Routes, Route, Navigate } from 'react-router-dom';
import { CampaignListPage } from './features/campaignList/CampaignListPage';
import { CampaignEditorPage } from './features/campaignEditor/CampaignEditorPage';
import { VersionsPage } from './features/versions/VersionsPage';

export function App() {
  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <Routes>
        <Route path="/" element={<CampaignListPage />} />
        <Route path="/campaigns/:campaignId/edit" element={<CampaignEditorPage />} />
        <Route path="/campaigns/:campaignId/versions" element={<VersionsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
