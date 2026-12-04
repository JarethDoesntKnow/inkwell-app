import { useEffect, useState } from 'react';
import { onSessionWords } from './goals.js';

export default function SessionWords() {
  const [words, setWords] = useState(0);
  useEffect(() => onSessionWords(setWords), []);
  return <div className="stat"><div className="v">{words}</div><div className="k">Words this session</div></div>;
}
