const router = require('express').Router();
const { isAuthenticated } = require('../middleware/auth');
const { rateLimit } = require('express-rate-limit');
const { analyze } = require('../originality/analyze');

router.post('/', isAuthenticated, rateLimit({
    windowMs: 60000, limit: 60, keyGenerator: req => req.user.id,
    message: { message: 'Please pause before checking again.' }
}), (req, res) => {
    const { text } = req.body;
    if (typeof text !== 'string' || text.length > 12000) {
        return res.status(400).json({ message: 'Check one answer of up to 12,000 characters.' });
    }
    res.json(analyze(text));
});
module.exports = router;
