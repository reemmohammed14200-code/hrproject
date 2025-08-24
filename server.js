// server.js (CommonJS)
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs-extra');
const { v4: uuidv4 } = require('uuid');
const config = require('./config');
require('dotenv').config();

// LangChain
const { ChatOpenAI, OpenAIEmbeddings } = require('@langchain/openai');
const { RecursiveCharacterTextSplitter } = require('langchain/text_splitter');
const { PDFLoader } = require('langchain/document_loaders/fs/pdf');
const { DocxLoader } = require('langchain/document_loaders/fs/docx');

const app = express();
const PORT = config.PORT;

// Middleware
app.use(cors({
  origin: config.CORS_ORIGINS,
  credentials: true, methods: ['GET','POST','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization']
}));
app.use(express.json({ limit: '25mb' }));
app.use(express.static('.'));

// Multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(process.cwd(), config.UPLOADS_DIR);
    fs.ensureDirSync(dir);
    cb(null, dir);
  },
  filename: (req, file, cb) => cb(null, `${uuidv4()}-${file.originalname}`)
});
const upload = multer({
  storage,
  limits: { fileSize: (Number(config.MAX_FILE_SIZE_MB) * 1024 * 1024) },
  fileFilter: (req, file, cb) => {
    const ok = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];
    if (ok.includes(file.mimetype)) return cb(null, true);
    cb(new Error('Only PDF/DOCX files are allowed'));
  }
});

// LLM & Embeddings
const llm = new ChatOpenAI({
  openAIApiKey: config.OPENAI_API_KEY,
  modelName: config.OPENAI_MODEL,
  temperature: 0.2
});
const embeddings = new OpenAIEmbeddings({
  apiKey: config.OPENAI_API_KEY,
  model: 'text-embedding-3-small'
});

// Simple in-memory storage instead of ChromaDB
let lawDocuments = [];
let contractDocuments = [];

const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: config.CHUNK_SIZE, chunkOverlap: config.CHUNK_OVERLAP,
  separators: ['\n\n','\n',' ','']
});

// Simple similarity search function
function simpleSimilaritySearch(query, documents, topK = 5) {
  const queryLower = query.toLowerCase();
  const scored = documents.map(doc => {
    let score = 0;
    const content = doc.pageContent.toLowerCase();
    
    // Simple word matching
    const words = queryLower.split(' ');
    words.forEach(word => {
      if (content.includes(word)) score += 1;
    });
    
    return { ...doc, score };
  });
  
  return scored
    .filter(d => d.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

async function ensureExistingCollections() {
  try {
    console.log('📝 Using simple in-memory storage (no ChromaDB needed)');
    console.log('📊 Law documents:', lawDocuments.length);
    console.log('📊 Contract documents:', contractDocuments.length);
  } catch (e) {
    console.error('Init collections error:', e.message);
  }
}

async function loadDocsFromBackend() {
  // تحميل قوانين جاهزة من مجلد backend_laws عند أول تشغيل (اختياري)
  const dir = path.join(process.cwd(), config.BACKEND_LAWS_DIR);
  if (!fs.existsSync(dir)) return;

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.pdf') || f.endsWith('.docx'));
  if (!files.length) return;

  console.log(`📚 Found ${files.length} backend law files`);

  for (const f of files) {
    try {
      const p = path.join(dir, f);
      const loader = f.endsWith('.pdf') ? new PDFLoader(p) : new DocxLoader(p);
      const docs = await loader.load();
      const chunks = await splitter.splitDocuments(docs);
      chunks.forEach(d => d.metadata = { ...(d.metadata||{}), type:'law', fileName:f, source:'backend_laws' });
      
      // Add to simple storage instead of ChromaDB
      lawDocuments = lawDocuments.concat(chunks);
      console.log(`✅ Loaded ${chunks.length} chunks from ${f}`);
    } catch (error) {
      console.error(`❌ Error loading ${f}:`, error.message);
    }
  }
  
  console.log(`📊 Total law documents loaded: ${lawDocuments.length} chunks`);
}

// ====== رفع القوانين ======
app.post('/admin/upload-law', upload.single('document'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success:false, error:'No file uploaded' });

    const filePath = req.file.path;
    const fileName = req.file.originalname;
    const loader = fileName.endsWith('.pdf') ? new PDFLoader(filePath) : new DocxLoader(filePath);
    const docs = await loader.load();
    const chunks = await splitter.splitDocuments(docs);
    chunks.forEach(d => d.metadata = { ...(d.metadata||{}), type:'law', fileName, source:'upload/admin' });

    // Add to simple storage instead of ChromaDB
    lawDocuments = lawDocuments.concat(chunks);

    await fs.remove(filePath);
    res.json({ 
      success:true, 
      message:`تم تحميل قانون: ${fileName}`, 
      chunks: chunks.length, 
      type:'law',
      totalChunks: lawDocuments.length
    });
  } catch (e) {
    console.error('upload-law error:', e);
    res.status(500).json({ success:false, error: e.message });
  }
});

// ====== رفع عقد للتحليل ======
app.post('/upload-contract', upload.single('document'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success:false, error:'No file uploaded' });

    const filePath = req.file.path;
    const fileName = req.file.originalname;
    const loader = fileName.endsWith('.pdf') ? new PDFLoader(filePath) : new DocxLoader(filePath);
    const docs = await loader.load();
    const chunks = await splitter.splitDocuments(docs);
    chunks.forEach(d => d.metadata = { ...(d.metadata||{}), type:'contract', fileName, source:'upload/user' });

    // Add to simple storage instead of ChromaDB
    contractDocuments = contractDocuments.concat(chunks);

    await fs.remove(filePath);
    res.json({ 
      success:true, 
      message:`تم تحميل العقد: ${fileName}`, 
      chunks: chunks.length, 
      type:'contract',
      totalChunks: contractDocuments.length
    });
  } catch (e) {
    console.error('upload-contract error:', e);
    res.status(500).json({ success:false, error: e.message });
  }
});

// ====== الدردشة RAG ======
app.post('/chat', async (req, res) => {
  try {
    const { message, history = [], mode = 'law' } = req.body || {};
    if (!message) return res.status(400).json({ error:'Message is required' });

    let documents = [];
    if (mode === 'law') {
      if (lawDocuments.length === 0) {
        return res.json({ 
          response:'لم تُحمّل قوانين بعد. يرجى رفعها من لوحة الإدارة.', 
          sources:[] 
        });
      }
      documents = lawDocuments;
    } else if (mode === 'contract') {
      if (contractDocuments.length === 0) {
        return res.json({ 
          response:'لم يتم رفع عقد للتحليل بعد. ارفع العقد أولاً.', 
          sources:[] 
        });
      }
      documents = contractDocuments;
    }

    // Use simple similarity search instead of ChromaDB
    const results = simpleSimilaritySearch(message, documents, 6);

    if (results.length === 0) {
      return res.json({ 
        response:'لم أجد معلومات ذات صلة في الوثائق المحملة. حاول صياغة السؤال بطريقة مختلفة.', 
        sources:[] 
      });
    }

    const context = results.map((r,i) =>
      `[#${i+1}] (${r.metadata?.type} | ${r.metadata?.fileName})\n${r.pageContent}`
    ).join('\n\n');

    const system = `
أنت مساعد قانوني سعودي يعتمد على سياق RAG فقط. أجب بالعربية بدقة.
- لا تختلق معلومات. إن لم تجد جوابًا واضحًا من السياق فقل ذلك.
- اختم بـ "المصادر:" مع [#] واسم الملف.
`;

    // Fix: Use direct OpenAI API call to avoid LangChain message format issues
    const prompt = `${system}\n\nسؤال:\n${message}\n\nالسياق:\n${context || '(لا سياق)'}`;

    console.log('📝 Sending to OpenAI:', { message, mode, resultsCount: results.length });

    // Use direct OpenAI call instead of LangChain
    const { OpenAI } = require('openai');
    const openai = new OpenAI({
      apiKey: config.OPENAI_API_KEY
    });

    const completion = await openai.chat.completions.create({
      model: config.OPENAI_MODEL,
      messages: [
        { role: 'user', content: prompt }
      ],
      temperature: 0.2,
      max_tokens: 1000
    });

    const ai = { content: completion.choices[0].message.content };
    const sources = results.map((r,i) => ({
      type: r.metadata?.type || mode,
      fileName: r.metadata?.fileName || 'غير معروف',
      content: r.pageContent.slice(0, 400) + (r.pageContent.length > 400 ? '...' : ''),
      ref: `#${i+1}`
    }));

    res.json({ response: ai.content, sources });
  } catch (e) {
    console.error('chat error:', e);
    res.status(500).json({ error:'Chat failed', details: e.message });
  }
});

// ====== الإحصائيات ======
app.get('/documents', async (req, res) => {
  try {
    res.json({ 
      lawDocuments: lawDocuments.length, 
      contractDocuments: contractDocuments.length 
    });
  } catch (e) {
    console.error('documents error:', e);
    res.status(500).json({ error:'Cannot read counts', details: e.message });
  }
});

// ====== الحذف ======
app.delete('/documents', async (req, res) => {
  try {
    const { type } = req.body || {};
    if (!type || type === 'law') {
      lawDocuments = [];
    }
    if (!type || type === 'contract') {
      contractDocuments = [];
    }
    res.json({ message: `تم حذف ${type || 'جميع'} الوثائق بنجاح` });
  } catch (e) {
    console.error('clear error:', e);
    res.status(500).json({ error:'Delete failed', details: e.message });
  }
});

// ====== الصحة ======
app.get('/health', (req, res) => {
  res.json({
    status: 'OK',
    law: lawDocuments.length,
    contract: contractDocuments.length,
    ts: new Date().toISOString()
  });
});




// ===== Initialize documents =====
async function initializeDocuments() {
  try {
    await ensureExistingCollections();
    await loadDocsFromBackend();
    console.log('✅ Documents initialization complete');
  } catch (err) {
    console.error('❌ Error initializing documents:', err);
  }
}

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  // Load documents in background
  initializeDocuments()
    .then(() => console.log('✅ Documents ready'))
    .catch(err => console.error('❌ Init error:', err));
});

