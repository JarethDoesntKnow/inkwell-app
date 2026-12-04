export function Setting({ name, desc, children }: { name: string; desc?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="setting">
      <div className="info">
        <div className="name">{name}</div>
        {desc && <div className="desc">{desc}</div>}
      </div>
      <div>{children}</div>
    </div>
  );
}
