require('dotenv').config();
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const IG_USER_ID = process.env.IG_USER_ID;
const ACCESS_TOKEN = process.env.ACCESS_TOKEN;
const API_VERSION = 'v26.0';

if (!IG_USER_ID || !ACCESS_TOKEN) {
  console.warn('⚠️  Configure IG_USER_ID e ACCESS_TOKEN no arquivo .env antes de postar.');
}

const upload = multer({ dest: path.join(__dirname, 'tmp') });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// Passo 1: cria o container de upload resumível (vídeo local, não precisa de URL pública)
async function createContainer(caption) {
  const url = `https://graph.facebook.com/${API_VERSION}/${IG_USER_ID}/media`;
  const params = new URLSearchParams({
    media_type: 'REELS',
    upload_type: 'resumable',
    caption: caption || '',
    access_token: ACCESS_TOKEN,
  });
  const res = await fetch(`${url}?${params.toString()}`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(`Erro ao criar container: ${JSON.stringify(data)}`);
  return data.id; // IG_MEDIA_CONTAINER_ID
}

// Passo 2: envia o arquivo de vídeo direto do disco para o container
async function uploadVideo(containerId, filePath) {
  const stat = fs.statSync(filePath);
  const fileBuffer = fs.readFileSync(filePath);
  const res = await fetch(`https://rupload.facebook.com/ig-api-upload/${containerId}`, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${ACCESS_TOKEN}`,
      file_offset: '0',
      'Content-Length': stat.size.toString(),
    },
    body: fileBuffer,
  });
  const data = await res.json();
  if (!res.ok || data.success !== true) {
    throw new Error(`Erro no upload do vídeo: ${JSON.stringify(data)}`);
  }
}

// Passo 3: espera o Instagram terminar de processar o vídeo
async function waitUntilReady(containerId, { intervalMs = 5000, timeoutMs = 10 * 60 * 1000 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(
      `https://graph.facebook.com/${API_VERSION}/${containerId}?fields=status_code&access_token=${ACCESS_TOKEN}`
    );
    const data = await res.json();
    if (data.status_code === 'FINISHED') return;
    if (data.status_code === 'ERROR') throw new Error('Instagram falhou ao processar o vídeo.');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('Tempo esgotado esperando o Instagram processar o vídeo.');
}

// Passo 4: publica de fato no perfil
async function publishContainer(containerId) {
  const url = `https://graph.facebook.com/${API_VERSION}/${IG_USER_ID}/media_publish`;
  const params = new URLSearchParams({
    creation_id: containerId,
    access_token: ACCESS_TOKEN,
  });
  const res = await fetch(`${url}?${params.toString()}`, { method: 'POST' });
  const data = await res.json();
  if (!res.ok) throw new Error(`Erro ao publicar: ${JSON.stringify(data)}`);
  return data;
}

app.post('/upload', upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Nenhum vídeo enviado.' });
  const caption = req.body.caption || '';
  const filePath = req.file.path;

  try {
    const containerId = await createContainer(caption);
    await uploadVideo(containerId, filePath);
    await waitUntilReady(containerId);
    const result = await publishContainer(containerId);
    res.json({ ok: true, result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    fs.unlink(filePath, () => {});
  }
});

app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
