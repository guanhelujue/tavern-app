import { createContext, useContext, useState } from 'react';
import { Modal, View, type ModalProps } from 'react-native';
import { ModelRoutePicker, type ModelRoutePickerProps } from './ModelRoutePicker';

export type HostedModelPicker = Omit<ModelRoutePickerProps, 'visible' | 'onClose' | 'inline'>;
const Context = createContext<((picker: HostedModelPicker) => void) | null>(null);

/** Both screens share one native modal and its Android back / web Escape handler. */
export function ModelPickerHost({ children, onRequestClose, ...modal }: ModalProps) {
  const [picker, open] = useState<HostedModelPicker | null>(null);
  const closePicker = () => open(null);
  return <Modal {...modal} onRequestClose={picker ? closePicker : onRequestClose}>
    <Context.Provider value={open}>
      <View style={{ flex: 1, display: picker ? 'none' : 'flex' }}>{children}</View>
      {picker && <ModelRoutePicker {...picker} inline visible onClose={closePicker}
        onSelect={(model, provider) => { picker.onSelect(model, provider); closePicker(); }}
        followOption={picker.followOption && { ...picker.followOption, onPress: () => { picker.followOption!.onPress(); closePicker(); } }} />}
    </Context.Provider>
  </Modal>;
}

export function useModelPickerHost() { return useContext(Context); }
