import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { MongoClient } from 'mongodb';

const app = express();
const port = process.env.PORT || 5000;

const mongoUri = process.env.MONGODB_URI;
const imgbbApiKey = process.env.IMGBB_API_KEY || process.env.IMGBB_KEY;

const client = new MongoClient(mongoUri);

const ALLOWED_CATEGORIES = ['Fiction', 'Science', 'History', 'Kids', 'Others'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));

let booksCollection;

async function getBooksCollection() {
  if (!booksCollection) {
    await client.connect();
    const db = client.db('booknook');
    booksCollection = db.collection('books');
  }
  return booksCollection;
}

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'BookNook Server is running' });
});

// GET /books — Public route: get all books 
app.get('/books', async (req, res) => {
  try {
    const collection = await getBooksCollection();

    const books = await collection.find({}).toArray();

    res.status(200).json(books);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Failed to fetch books' });
  }
});

async function uploadToImgBB(base64Image) {
  if (!imgbbApiKey) {
    throw new Error('IMGBB_API_KEY is missing in environment variables');
  }

  const formData = new FormData();
  formData.append('image', base64Image);

  const response = await fetch(
    `https://api.imgbb.com/1/upload?key=${encodeURIComponent(imgbbApiKey)}`,
    {
      method: 'POST',
      body: formData,
    }
  );

  const result = await response.json();

  if (!response.ok || !result?.success) {
    throw new Error(result?.error?.message || 'ImgBB image upload failed');
  }

  return result.data.display_url || result.data.url;
}

// POST /books — Add a new book (supports multipart file upload or base64/URL image)
app.post('/books', upload.single('image'), async (req, res) => {
  try {
    const {
      title,
      author,
      category,
      image,
      description,
      userName,
      userEmail,
      totalCopies,
    } = req.body ?? {};

    if (
      !title ||
      !author ||
      !category ||
      (!req.file && !image) ||
      !description ||
      !userName ||
      !userEmail
    ) {
      return res.status(400).json({
        message:
          'All fields are required: title, author, category, image, description, userName, userEmail',
      });
    }

    if (!ALLOWED_CATEGORIES.includes(category)) {
      return res.status(400).json({
        message: `Category must be one of: ${ALLOWED_CATEGORIES.join(', ')}`,
      });
    }

    const parsedCopies =
      totalCopies !== undefined ? Number(totalCopies) : 1;
    if (Number.isNaN(parsedCopies) || parsedCopies < 0) {
      return res.status(400).json({
        message: 'totalCopies must be a non-negative number',
      });
    }

    let imageUrl;
    if (req.file) {
      const base64 = req.file.buffer.toString('base64');
      imageUrl = await uploadToImgBB(base64);
    } else if (typeof image === 'string' && /^https?:\/\//i.test(image.trim())) {
      imageUrl = image.trim();
    } else if (typeof image === 'string') {
      const base64 = image.replace(/^data:image\/\w+;base64,/, '').trim();
      imageUrl = await uploadToImgBB(base64);
    }

    const newBook = {
      title: String(title).trim(),
      author: String(author).trim(),
      category,
      image: imageUrl,
      description: String(description).trim(),
      userName: String(userName).trim(),
      userEmail: String(userEmail).trim(),
      totalCopies: parsedCopies,
      createdAt: new Date(),
    };

    const collection = await getBooksCollection();
    const result = await collection.insertOne(newBook);

    res.status(201).json({
      message: 'Book added successfully',
      book: { _id: result.insertedId, ...newBook },
    });
  } catch (error) {
    console.error('Error adding book:', error);
    res.status(500).json({ message: 'Failed to add book' });
  }
});

async function startServer() {
  try {
    await getBooksCollection();
    console.log('You successfully connected to MongoDB!');
    app.listen(port, () => {
      console.log(`BookNook server listening on port ${port}`);
    });
  } catch (err) {
    console.error('Failed to connect to MongoDB:', err);
    process.exit(1);
  }
}

startServer();
