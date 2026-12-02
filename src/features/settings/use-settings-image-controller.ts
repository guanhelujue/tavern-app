import { useMemo, useState } from 'react';

import type { ImageGenerationSettings } from '@/types/tavern';
import { buildImageModelPresetCatalog, buildImageModelRouteCatalog } from '@/utils/image-model-route-catalog';

export function useSettingsImageController(imageGenerationSettings: ImageGenerationSettings) {
  const [editingImageProviderId, setEditingImageProviderId] = useState('');
  const [isImageConnectionTypePickerOpen, setIsImageConnectionTypePickerOpen] = useState(false);
  const imageProviderList = useMemo(
    () => Object.values(imageGenerationSettings.providers).sort((left, right) => left.name.localeCompare(right.name)),
    [imageGenerationSettings.providers],
  );
  const defaultImageProvider = imageGenerationSettings.providers[imageGenerationSettings.providerId];
  const imageProvider = imageGenerationSettings.providers[editingImageProviderId] ?? defaultImageProvider ?? imageProviderList[0];
  const imageModelCatalog = useMemo(() => buildImageModelRouteCatalog(imageGenerationSettings.providers, imageGenerationSettings.providerId), [imageGenerationSettings.providers, imageGenerationSettings.providerId]);
  const imageModelPresets = useMemo(() => imageProvider ? buildImageModelPresetCatalog(imageProvider) : [], [imageProvider]);
  return {
    editingImageProviderId,
    setEditingImageProviderId,
    isImageConnectionTypePickerOpen,
    setIsImageConnectionTypePickerOpen,
    imageProviderList,
    defaultImageProvider,
    imageProvider,
    imageModelCatalog,
    imageModelPresets,
    isLocalImageConnection: imageProvider?.protocol === 'comfyui',
  };
}
