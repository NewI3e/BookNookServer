import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { MongoClient, ObjectId } from 'mongodb';

const app = express();
const port = process.env.PORT || 5000;

const mongoUri = process.env.MONGODB_URI;
const imgbbApiKey = process.env.IMGBB_API_KEY || process.env.IMGBB_KEY;
const jwtSecret = process.env.JWT_SECRET;
const betterAuthUrl = process.env.BETTER_AUTH_URL ;
const jwks = createRemoteJWKSet(new URL(`${betterAuthUrl}/api/auth/jwks`));

if (!jwtSecret) {
  console.warn('Warning: JWT_SECRET is not set in .env');
}

const client = new MongoClient(mongoUri);

const ALLOWED_CATEGORIES = ['Fiction', 'Science', 'History', 'Kids', 'Others'];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));

let db;

async function getDb() {
  if (!db) {
    await client.connect();
    db = client.db('booknook');
  }
  return db;
}

async function getBooksCollection() {
  const database = await getDb();
  return database.collection('books');
}

async function getUsersCollection() {
  const database = await getDb();
  return database.collection('users');
}

async function getBorrowsCollection() {
  const database = await getDb();
  return database.collection('borrows');
}

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'BookNook Server is running' });
});

// GET /books — Public route: get all books (supports optional ?email= and ?limit=)
app.get('/books', async (req, res) => {
  try {
    const collection = await getBooksCollection();
    const { email, limit } = req.query;

    const filter = {};
    if (email) {
      filter.userEmail = {
        $regex: new RegExp(`^${String(email).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      };
    }

    let cursor = collection.find(filter).sort({ createdAt: -1 });

    const parsedLimit = Number.parseInt(String(limit), 10);
    if (!Number.isNaN(parsedLimit) && parsedLimit > 0) {
      cursor = cursor.limit(parsedLimit);
    }

    const books = await cursor.toArray();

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



async function verifyJWT(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Unauthorized: No token provided' });
  }

  const token = authHeader.split(' ')[1];

  // Try BetterAuth JWKS verification first
  try {
    const { payload } = await jwtVerify(token, jwks);
    req.user = {
      id: payload.sub || payload.id,
      name: payload.name,
      email: payload.email,
    };
    return next();
  } catch {
    // Fallback to symmetric JWT_SECRET verification
  }

  if (!jwtSecret) {
    return res
      .status(403)
      .json({ message: 'Forbidden: Invalid or expired token' });
  }

  try {
    const decoded = jwt.verify(token, jwtSecret);
    req.user = decoded;
    return next();
  } catch {
    return res
      .status(403)
      .json({ message: 'Forbidden: Invalid or expired token' });
  }
}

// POST /books — Add a new book (Protected by JWT; supports file upload via ImgBB)
app.post('/books', verifyJWT, upload.single('image'), async (req, res) => {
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

    const resolvedName = userName || req.user?.name;
    const resolvedEmail = userEmail || req.user?.email;

    if (
      !title ||
      !author ||
      !category ||
      (!req.file && !image) ||
      !description ||
      !resolvedName ||
      !resolvedEmail
    ) {
      return res.status(400).json({
        message:
          'All fields are required: title, author, category, image, description',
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
      userName: String(resolvedName).trim(),
      userEmail: String(resolvedEmail).trim(),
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

// PATCH /books/:id — Update a book owned by the logged-in user
app.patch('/books/:id', verifyJWT, upload.single('image'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid book ID' });
    }

    const collection = await getBooksCollection();
    const existingBook = await collection.findOne({ _id: new ObjectId(id) });

    if (!existingBook) {
      return res.status(404).json({ message: 'Book not found' });
    }

    if (
      existingBook.userEmail?.toLowerCase() !== req.user?.email?.toLowerCase()
    ) {
      return res
        .status(403)
        .json({ message: 'Forbidden: You can only edit your own books' });
    }

    const { title, author, category, description, totalCopies, image } =
      req.body ?? {};

    const updates = {};
    if (title !== undefined) updates.title = String(title).trim();
    if (author !== undefined) updates.author = String(author).trim();
    if (description !== undefined)
      updates.description = String(description).trim();

    if (category !== undefined) {
      if (!ALLOWED_CATEGORIES.includes(category)) {
        return res.status(400).json({
          message: `Category must be one of: ${ALLOWED_CATEGORIES.join(', ')}`,
        });
      }
      updates.category = category;
    }

    if (totalCopies !== undefined) {
      const parsedCopies = Number(totalCopies);
      if (Number.isNaN(parsedCopies) || parsedCopies < 0) {
        return res
          .status(400)
          .json({ message: 'totalCopies must be a non-negative number' });
      }
      updates.totalCopies = parsedCopies;
    }

    if (req.file) {
      const base64 = req.file.buffer.toString('base64');
      updates.image = await uploadToImgBB(base64);
    } else if (typeof image === 'string' && /^https?:\/\//i.test(image.trim())) {
      updates.image = image.trim();
    }

    const updatedBook = await collection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: updates },
      { returnDocument: 'after' }
    );

    res.status(200).json({
      message: 'Book updated successfully',
      book: updatedBook,
    });
  } catch (error) {
    console.error('Error updating book:', error);
    res.status(500).json({ message: 'Failed to update book' });
  }
});





// DELETE /books/:id — Delete a book owned by the logged-in user
app.delete('/books/:id', verifyJWT, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid book ID' });
    }

    const collection = await getBooksCollection();
    const existingBook = await collection.findOne({ _id: new ObjectId(id) });

    if (!existingBook) {
      return res.status(404).json({ message: 'Book not found' });
    }

    if (
      existingBook.userEmail?.toLowerCase() !== req.user?.email?.toLowerCase()
    ) {
      return res
        .status(403)
        .json({ message: 'Forbidden: You can only delete your own books' });
    }

    await collection.deleteOne({ _id: new ObjectId(id) });

    res.status(200).json({
      message: 'Book deleted successfully',
      deletedId: id,
    });
  } catch (error) {
    console.error('Error deleting book:', error);
    res.status(500).json({ message: 'Failed to delete book' });
  }
});

// GET /books/:id — Get a single book by ID
app.get('/books/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid book ID' });
    }

    const collection = await getBooksCollection();
    const book = await collection.findOne({ _id: new ObjectId(id) });

    if (!book) {
      return res.status(404).json({ message: 'Book not found' });
    }

    res.status(200).json(book);
  } catch (error) {
    console.error('Error fetching book details:', error);
    res.status(500).json({ message: 'Failed to fetch book details' });
  }
});

// POST /borrows — Borrow a book (Protected by JWT; prevents double borrow & decrements copies)
app.post('/borrows', verifyJWT, async (req, res) => {
  try {
    const { bookId, returnDate } = req.body ?? {};

    if (!bookId || !ObjectId.isValid(bookId)) {
      return res.status(400).json({ message: 'Valid bookId is required' });
    }

    const userEmail = String(req.user?.email || '').trim().toLowerCase();
    const userName = String(req.user?.name || '').trim();

    if (!userEmail) {
      return res.status(401).json({ message: 'Unauthorized user' });
    }

    const borrowsCollection = await getBorrowsCollection();
    const booksCollection = await getBooksCollection();

    // Prevent borrowing the same book twice at the same time
    const alreadyBorrowed = await borrowsCollection.findOne({
      bookId: String(bookId),
      userEmail,
    });

    if (alreadyBorrowed) {
      return res.status(409).json({
        message: 'You have already borrowed this book. Return it first.',
      });
    }

    // Atomically decrement totalCopies only if > 0
    const updatedBook = await booksCollection.findOneAndUpdate(
      { _id: new ObjectId(bookId), totalCopies: { $gt: 0 } },
      { $inc: { totalCopies: -1 } },
      { returnDocument: 'after' }
    );

    if (!updatedBook) {
      const exists = await booksCollection.findOne({ _id: new ObjectId(bookId) });
      if (!exists) {
        return res.status(404).json({ message: 'Book not found' });
      }
      return res.status(400).json({
        message: 'This book is currently not available',
      });
    }

    const borrowDate = new Date();
    const parsedReturnDate = returnDate
      ? new Date(returnDate)
      : new Date(borrowDate.getTime() + 10 * 24 * 60 * 60 * 1000);

    const newBorrow = {
      bookId: String(bookId),
      bookTitle: updatedBook.title,
      bookImage: updatedBook.image,
      userName,
      userEmail,
      borrowDate,
      returnDate: parsedReturnDate,
    };

    const result = await borrowsCollection.insertOne(newBorrow);

    res.status(201).json({
      message: 'Book borrowed successfully',
      borrow: { _id: result.insertedId, ...newBorrow },
      totalCopies: updatedBook.totalCopies,
    });
  } catch (error) {
    console.error('Error borrowing book:', error);
    res.status(500).json({ message: 'Failed to borrow book' });
  }
});

// GET /borrows — Get borrows for the logged-in user (Protected by JWT)
app.get('/borrows', verifyJWT, async (req, res) => {
  try {
    const userEmail = String(req.user?.email || '').trim().toLowerCase();
    const borrowsCollection = await getBorrowsCollection();

    const borrows = await borrowsCollection
      .find({ userEmail })
      .sort({ borrowDate: -1 })
      .toArray();

    res.status(200).json(borrows);
  } catch (error) {
    console.error('Error fetching borrows:', error);
    res.status(500).json({ message: 'Failed to fetch borrows' });
  }
});

// DELETE /borrows/:id — Return a borrowed book & increment copies (Protected by JWT)
app.delete('/borrows/:id', verifyJWT, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ message: 'Invalid borrow ID' });
    }

    const userEmail = String(req.user?.email || '').trim().toLowerCase();
    const borrowsCollection = await getBorrowsCollection();
    const existingBorrow = await borrowsCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!existingBorrow) {
      return res.status(404).json({ message: 'Borrow record not found' });
    }

    if (existingBorrow.userEmail?.toLowerCase() !== userEmail) {
      return res
        .status(403)
        .json({ message: 'Forbidden: You can only return your own borrows' });
    }

    await borrowsCollection.deleteOne({ _id: new ObjectId(id) });

    if (ObjectId.isValid(existingBorrow.bookId)) {
      const booksCollection = await getBooksCollection();
      await booksCollection.updateOne(
        { _id: new ObjectId(existingBorrow.bookId) },
        { $inc: { totalCopies: 1 } }
      );
    }

    const usersCollection = await getUsersCollection();
    await usersCollection.updateOne(
      { email: userEmail },
      { $inc: { returnedCount: 1 } }
    );

    res.status(200).json({
      message: 'Book returned successfully',
      deletedId: id,
    });
  } catch (error) {
    console.error('Error returning book:', error);
    res.status(500).json({ message: 'Failed to return book' });
  }
});

// GET /profile — Get logged-in user's profile and library activity stats
app.get('/profile', verifyJWT, async (req, res) => {
  try {
    const userEmail = String(req.user?.email || '').trim().toLowerCase();
    if (!userEmail) {
      return res.status(401).json({ message: 'Unauthorized user' });
    }

    const usersCollection = await getUsersCollection();
    const booksCollection = await getBooksCollection();
    const borrowsCollection = await getBorrowsCollection();

    let user = await usersCollection.findOne(
      { email: userEmail },
      { projection: { passwordHash: 0 } }
    );

    if (!user) {
      const newUser = {
        name: req.user?.name || userEmail.split('@')[0],
        email: userEmail,
        photoUrl: '',
        returnedCount: 0,
        createdAt: new Date(),
      };
      const inserted = await usersCollection.insertOne(newUser);
      user = { _id: inserted.insertedId, ...newUser };
    }

    const emailRegex = new RegExp(
      `^${userEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
      'i'
    );

    const [sharedCount, borrowedCount] = await Promise.all([
      booksCollection.countDocuments({ userEmail: { $regex: emailRegex } }),
      borrowsCollection.countDocuments({ userEmail }),
    ]);

    res.status(200).json({
      user: {
        id: user._id.toString(),
        name: user.name || '',
        email: user.email,
        photoUrl: user.photoUrl || '',
        createdAt: user.createdAt || new Date(),
      },
      stats: {
        shared: sharedCount,
        borrowed: borrowedCount,
        returned: user.returnedCount ?? 0,
      },
    });
  } catch (error) {
    console.error('Error fetching profile:', error);
    res.status(500).json({ message: 'Failed to load profile' });
  }
});

// PATCH /profile — Update logged-in user's profile (supports photo upload via ImgBB)
app.patch(
  '/profile',
  verifyJWT,
  upload.single('photo'),
  async (req, res) => {
    try {
      const userEmail = String(req.user?.email || '').trim().toLowerCase();
      if (!userEmail) {
        return res.status(401).json({ message: 'Unauthorized user' });
      }

      const { name } = req.body ?? {};
      if (!name || !String(name).trim()) {
        return res.status(400).json({ message: 'Full name is required' });
      }

      const updates = {
        name: String(name).trim(),
      };

      if (req.file) {
        const base64 = req.file.buffer.toString('base64');
        updates.photoUrl = await uploadToImgBB(base64);
      }

      const usersCollection = await getUsersCollection();
      const updatedUser = await usersCollection.findOneAndUpdate(
        { email: userEmail },
        { $set: updates },
        { returnDocument: 'after', projection: { passwordHash: 0 } }
      );

      if (!updatedUser) {
        return res.status(404).json({ message: 'User not found' });
      }

      res.status(200).json({
        message: 'Profile updated successfully',
        user: {
          id: updatedUser._id.toString(),
          name: updatedUser.name,
          email: updatedUser.email,
          photoUrl: updatedUser.photoUrl || '',
          createdAt: updatedUser.createdAt,
        },
      });
    } catch (error) {
      console.error('Error updating profile:', error);
      res.status(500).json({ message: 'Failed to update profile' });
    }
  }
);





















// POST /auth/register — Register a new user (supports photo file upload via ImgBB)
app.post('/auth/register', upload.single('photo'), async (req, res) => {
  try {
    const { name, email, photoUrl, password } = req.body ?? {};

    if (!name || !email || !password) {
      return res.status(400).json({
        message: 'Name, email, and password are required',
      });
    }

    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    if (!hasUpper || !hasLower || password.length < 6) {
      return res.status(400).json({
        message:
          'Password must include an uppercase letter, a lowercase letter, and be at least 6 characters long',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const usersCollection = await getUsersCollection();
    const existingUser = await usersCollection.findOne({
      email: normalizedEmail,
    });

    if (existingUser) {
      return res.status(409).json({
        message: 'An account with this email already exists',
      });
    }

    let uploadedPhotoUrl = '';
    if (req.file) {
      const base64 = req.file.buffer.toString('base64');
      uploadedPhotoUrl = await uploadToImgBB(base64);
    } else if (typeof photoUrl === 'string' && photoUrl.trim()) {
      uploadedPhotoUrl = photoUrl.trim();
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const newUser = {
      name: String(name).trim(),
      email: normalizedEmail,
      photoUrl: uploadedPhotoUrl,
      passwordHash,
      createdAt: new Date(),
    };

    const result = await usersCollection.insertOne(newUser);

    res.status(201).json({
      message: 'Registration successful! Please login.',
      user: {
        id: result.insertedId,
        name: newUser.name,
        email: newUser.email,
        photoUrl: newUser.photoUrl,
      },
    });
  } catch (error) {
    console.error('Error registering user:', error);
    res.status(500).json({ message: error.message || 'Failed to register user' });
  }
});

// GET /auth/me — Verify JWT and return current user
app.get('/auth/me', verifyJWT, async (req, res) => {
  try {
    const usersCollection = await getUsersCollection();
    const user = await usersCollection.findOne(
      { email: req.user.email },
      { projection: { passwordHash: 0 } }
    );

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.status(200).json({
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        photoUrl: user.photoUrl || '',
      },
    });
  } catch (error) {
    console.error('Error verifying user:', error);
    res.status(500).json({ message: 'Failed to verify user' });
  }
});

// POST /auth/login — Authenticate user and return JWT
app.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body ?? {};

    if (!email || !password) {
      return res.status(400).json({
        message: 'Email and password are required',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const usersCollection = await getUsersCollection();
    const user = await usersCollection.findOne({ email: normalizedEmail });

    if (!user) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const payload = {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
    };

    const token = jwt.sign(payload, jwtSecret, { expiresIn: '7d' });

    res.status(200).json({
      message: 'Login successful',
      token,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        photoUrl: user.photoUrl || '',
      },
    });
  } catch (error) {
    console.error('Error logging in:', error);
    res.status(500).json({ message: 'Failed to login' });
  }
});

// POST /auth/google — Issue JWT for BetterAuth Google-authenticated users
app.post('/auth/google', async (req, res) => {
  try {
    if (!jwtSecret) {
      return res
        .status(500)
        .json({ message: 'Server configuration error: JWT_SECRET is missing' });
    }

    const { name, email, photoUrl } = req.body ?? {};
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const usersCollection = await getUsersCollection();

    let user = await usersCollection.findOne({ email: normalizedEmail });
    if (!user) {
      const newUser = {
        name: name ? String(name).trim() : normalizedEmail.split('@')[0],
        email: normalizedEmail,
        photoUrl: photoUrl ? String(photoUrl).trim() : '',
        provider: 'google',
        createdAt: new Date(),
      };
      const result = await usersCollection.insertOne(newUser);
      user = { _id: result.insertedId, ...newUser };
    }

    const payload = {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
    };

    const token = jwt.sign(payload, jwtSecret, { expiresIn: '7d' });

    res.status(200).json({
      token,
      user: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        photoUrl: user.photoUrl || photoUrl || '',
      },
    });
  } catch (error) {
    console.error('Error issuing Google JWT:', error);
    res.status(500).json({ message: 'Failed to authenticate Google user' });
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
