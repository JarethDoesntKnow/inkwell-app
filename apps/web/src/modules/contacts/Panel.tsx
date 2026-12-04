import { openContacts } from './navigation.js';

export default function ContactsPanel() {
  return <section aria-label="Contacts sidebar">
    <button className="btn" onClick={() => openContacts()}>Open Contacts</button>
  </section>;
}
