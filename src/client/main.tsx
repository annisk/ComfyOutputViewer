import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import App from './App';
import GalleryPage from './pages/GalleryPage';
import WorkflowsPage from './pages/WorkflowsPage';
import { TagsProvider } from './contexts/TagsContext';
import './globals.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <TagsProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<App />}>
            {/* The gallery stays mounted while its viewer URL changes
                (/view/<path>), so scroll position and filters survive. */}
            <Route element={<GalleryPage key="output" library="output" />}>
              <Route index element={null} />
              <Route path="view/*" element={null} />
            </Route>
            <Route path="inputs" element={<GalleryPage key="input" library="input" />}>
              <Route index element={null} />
              <Route path="view/*" element={null} />
            </Route>
            <Route path="workflows" element={<WorkflowsPage />} />
            <Route path="workflows/:workflowId" element={<WorkflowsPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </TagsProvider>
  </React.StrictMode>
);
