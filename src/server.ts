import app from "./app.js";

const PORT = process.env.PORT || 300

app.listen(3000, () => {
    console.log(`Paysplit API is runnnin on port ${PORT}`);
})

