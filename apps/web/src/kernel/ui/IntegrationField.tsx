export const integrationField = (label: string, value: string, on: (v: string) => void, type = 'text', ph = '') => (
    <label className="field">
      <span>{label}</span>
      <input type={type} value={value} placeholder={ph} onChange={(e) => on(e.target.value)} />
    </label>
  );
