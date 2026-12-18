import GalleryWorkspace from '../components/gallery/GalleryWorkspace';
import type { ImageLibrary } from '../types';

export default function GalleryPage({ library = 'output' }: { library?: ImageLibrary }) {
  return <GalleryWorkspace library={library} />;
}
