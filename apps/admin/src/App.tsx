import { Routes, Route, Navigate } from 'react-router-dom';
import { LoginPage } from './features/auth/LoginPage';
import { RequireAuth } from './features/auth/RequireAuth';
import { CampaignListPage } from './features/campaignList/CampaignListPage';
import { CampaignEditorPage } from './features/campaignEditor/CampaignEditorPage';
import { VersionsPage } from './features/versions/VersionsPage';

export function App() {
  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        {/* Everything else needs a login. */}
        <Route element={<RequireAuth />}>
          <Route path="/" element={<CampaignListPage />} />
          <Route path="/campaigns/:campaignId/edit" element={<CampaignEditorPage />} />
          <Route path="/campaigns/:campaignId/versions" element={<VersionsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
