import express from 'express';
import { MongoClient } from 'mongodb';

const client = new MongoClient("mongodb+srv://abdullahkhan245896:abdullahkhan245896@cluster0.othdrf.mongodb.net/");

const app = express();
const port = 5000;

app.get('/', (req, res) => {
  res.send('Hello World!');
});
export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}
connectToMongoDB().catch(console.error);
app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});